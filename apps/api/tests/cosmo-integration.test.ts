import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDatabase, schema } from "../src/db/client.js";
import { processDueEvents, RETRY_DELAYS_MS } from "../src/modules/integrations/delivery.js";
import { setCosmoIntegrationEnabledForTests } from "../src/modules/integrations/flag.js";
import { clearDevMailbox, getDevMailbox } from "../src/modules/integrations/invite.service.js";
import { signReportLink } from "../src/modules/integrations/report-link.js";
import {
  api,
  createCandidate,
  createCandidateWithoutCase,
  createStaff,
  resetDatabase,
  TEST_PASSWORD,
  type StaffSession,
} from "./helpers.js";

/**
 * COSMO HR integration (docs/11-cosmo-integration.md).
 */

let superAdmin: StaffSession;
let key: string;
let clientId: string;
let refCounter = 0;

function nextRef(): string {
  refCounter += 1;
  return `cosmo-app-${Date.now().toString(36)}-${refCounter}`;
}

function cosmo(method: "get" | "post", path: string, body?: unknown, apiKey: string | null = key) {
  return api({
    method,
    path: `/api/integrations/v1${path}`,
    body,
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
  });
}

function newCasePayload(overrides: Record<string, unknown> = {}) {
  const ref = nextRef();
  return {
    external_ref: ref,
    candidate: {
      full_name: "Invited Candidate",
      email: `${ref}@example.test`,
      mobile: "+919812300000",
    },
    company: "Spacedraft",
    department: "Engineering",
    position: "Site Engineer",
    ...overrides,
  };
}

async function outboxFor(caseNumber: string) {
  const { db } = getDatabase();
  const [caseRow] = await db
    .select({ id: schema.bgvCases.id })
    .from(schema.bgvCases)
    .where(eq(schema.bgvCases.caseNumber, caseNumber))
    .limit(1);
  return db
    .select()
    .from(schema.integrationOutbox)
    .where(eq(schema.integrationOutbox.caseId, caseRow!.id))
    .orderBy(asc(schema.integrationOutbox.createdAt));
}

async function markAllDelivered(): Promise<void> {
  await getDatabase()
    .db.update(schema.integrationOutbox)
    .set({ status: "DELIVERED" })
    .where(eq(schema.integrationOutbox.status, "PENDING"));
}

describe("COSMO integration", () => {
  beforeAll(async () => {
    await resetDatabase();
    setCosmoIntegrationEnabledForTests(true);
    superAdmin = await createStaff(["SUPER_ADMINISTRATOR"]);
    const created = await api({
      method: "post",
      path: "/api/admin/integrations/clients",
      token: superAdmin.token,
      body: { name: "COSMO HR" },
    });
    expect(created.status).toBe(201);
    key = created.body.data.key;
    clientId = created.body.data.client.id;
  });

  afterAll(() => {
    setCosmoIntegrationEnabledForTests(undefined);
  });

  beforeEach(() => {
    clearDevMailbox();
  });

  describe("service key authentication", () => {
    it("rejects a request without a key", async () => {
      const response = await cosmo("get", "/cases", undefined, null);
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("UNAUTHENTICATED");
    });

    it("rejects a wrong key", async () => {
      const response = await cosmo("get", "/cases", undefined, "ciqk_this-is-not-a-real-key-at-all-000000000");
      expect(response.status).toBe(401);
    });

    it("rejects a user's access token", async () => {
      const response = await cosmo("get", "/cases", undefined, superAdmin.token);
      expect(response.status).toBe(401);
    });

    it("rejects a revoked key, and a rotated key replaces the old one", async () => {
      const created = await api({
        method: "post",
        path: "/api/admin/integrations/clients",
        token: superAdmin.token,
        body: { name: "Temporary" },
      });
      const tempKey = created.body.data.key as string;
      const tempId = created.body.data.client.id as string;
      expect((await cosmo("get", "/cases?limit=1", undefined, tempKey)).status).toBe(200);

      const rotated = await api({
        method: "post",
        path: `/api/admin/integrations/clients/${tempId}/rotate`,
        token: superAdmin.token,
      });
      expect(rotated.status).toBe(200);
      const newKey = rotated.body.data.key as string;
      expect((await cosmo("get", "/cases?limit=1", undefined, tempKey)).status).toBe(401);
      expect((await cosmo("get", "/cases?limit=1", undefined, newKey)).status).toBe(200);

      const revoked = await api({
        method: "post",
        path: `/api/admin/integrations/clients/${tempId}/revoke`,
        token: superAdmin.token,
      });
      expect(revoked.status).toBe(200);
      expect((await cosmo("get", "/cases?limit=1", undefined, newKey)).status).toBe(401);
    });

    it("stores only a hash of the key and audits calls and failures", async () => {
      const { db } = getDatabase();
      const [client] = await db
        .select()
        .from(schema.integrationClients)
        .where(eq(schema.integrationClients.id, clientId))
        .limit(1);
      expect(client!.keyHash).not.toContain(key);
      expect(key.startsWith(client!.keyPrefix)).toBe(true);

      await cosmo("get", "/cases?limit=1");
      await new Promise((resolve) => setTimeout(resolve, 50));
      const calls = await db
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.action, "INTEGRATION_API_CALL"));
      const failures = await db
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.action, "INTEGRATION_AUTH_FAILED"));
      expect(calls.length).toBeGreaterThan(0);
      expect(failures.length).toBeGreaterThanOrEqual(3);
    });

    it("only a Super Administrator can manage integration clients", async () => {
      const admin = await createStaff(["ADMINISTRATOR"]);
      const response = await api({
        method: "post",
        path: "/api/admin/integrations/clients",
        token: admin.token,
        body: { name: "Nope" },
      });
      expect(response.status).toBe(403);
    });
  });

  describe("POST /cases", () => {
    it("creates an invited candidate with the next Candidate ID and emails the invite", async () => {
      const payload = newCasePayload({ company: "Woodify" });
      const response = await cosmo("post", "/cases", payload);

      expect(response.status).toBe(201);
      expect(response.body.data.candidate_id).toMatch(/^CIQ-\d{4}-\d{6}$/);
      expect(response.body.data.case_id).toMatch(/^BGV-\d{4}-\d{6}$/);
      expect(response.body.data.status).toBe("BGV_INVITED");
      expect(response.body.data.version).toBe(1);
      expect(response.body.data.created).toBe(true);

      const detail = await cosmo("get", `/cases/${response.body.data.case_id}`);
      expect(detail.body.data.company).toBe("Woodify Homes");
      expect(detail.body.data.source).toBe("cosmo");
      expect(detail.body.data.external_ref).toBe(payload.external_ref);

      const mail = getDevMailbox();
      expect(mail).toHaveLength(1);
      expect(mail[0]!.kind).toBe("invite");
      expect(mail[0]!.to).toBe(payload.candidate.email);
      expect(mail[0]!.html).toContain(response.body.data.candidate_id);
      expect(mail[0]!.link).toMatch(/\/accept-invite\?token=/);
    });

    it("allocates Candidate IDs in sequence", async () => {
      const first = await cosmo("post", "/cases", newCasePayload());
      const second = await cosmo("post", "/cases", newCasePayload());
      const seq = (id: string) => Number(id.split("-")[2]);
      expect(seq(second.body.data.candidate_id)).toBe(seq(first.body.data.candidate_id) + 1);
    });

    it("is idempotent on external_ref", async () => {
      const payload = newCasePayload();
      const first = await cosmo("post", "/cases", payload);
      const second = await cosmo("post", "/cases", payload);
      const [third, fourth] = await Promise.all([
        cosmo("post", "/cases", payload),
        cosmo("post", "/cases", payload),
      ]);

      expect(first.status).toBe(201);
      for (const replay of [second, third, fourth]) {
        expect(replay.status).toBe(200);
        expect(replay.body.data.case_id).toBe(first.body.data.case_id);
        expect(replay.body.data.created).toBe(false);
      }
      const { db } = getDatabase();
      const links = await db
        .select()
        .from(schema.integrationCaseLinks)
        .where(eq(schema.integrationCaseLinks.externalRef, payload.external_ref));
      expect(links).toHaveLength(1);
    });

    it("reuses an existing candidate found by email", async () => {
      const candidate = await createCandidateWithoutCase();
      const response = await cosmo(
        "post",
        "/cases",
        newCasePayload({ candidate: { full_name: "Registered Candidate", email: candidate.email.toUpperCase(), mobile: "+919812345678" } }),
      );
      expect(response.status).toBe(201);
      expect(response.body.data.candidate_id).toBe(candidate.candidateId);
      // An active account goes straight to document upload and is told to sign in.
      expect(response.body.data.status).toBe("DOCUMENT_UPLOAD_IN_PROGRESS");
      expect(getDevMailbox()[0]!.kind).toBe("new_case");
    });

    it("links a case the candidate started in CheckIQ, and keeps one open case per package", async () => {
      const candidate = await createCandidate();
      const payload = newCasePayload({
        candidate: { full_name: "Test Candidate", email: candidate.email, mobile: "+919812345678" },
      });
      const linked = await cosmo("post", "/cases", payload);
      expect(linked.status).toBe(200);
      expect(linked.body.data.linked_existing).toBe(true);
      expect(linked.body.data.candidate_id).toBe(candidate.candidateId);

      const detail = await cosmo("get", `/cases/${linked.body.data.case_id}`);
      expect(detail.body.data.external_ref).toBe(payload.external_ref);
      expect(detail.body.data.source).toBe("checkiq");

      const second = await cosmo("post", "/cases", { ...payload, external_ref: nextRef() });
      expect(second.status).toBe(409);
      expect(second.body.error.details.case_id).toBe(linked.body.data.case_id);
    });

    it("validates the body", async () => {
      const response = await cosmo("post", "/cases", { external_ref: "x" });
      expect(response.status).toBe(422);
    });
  });

  describe("accepting the invite", () => {
    it("sets the password, verifies the email and opens the case for documents", async () => {
      const created = await cosmo("post", "/cases", newCasePayload());
      const mail = getDevMailbox()[0]!;
      const token = new URL(mail.link, "http://localhost").searchParams.get("token")!;

      const accept = await api({
        method: "post",
        path: "/api/auth/accept-invite",
        body: { token, password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD },
      });
      expect(accept.status).toBe(200);

      const detail = await cosmo("get", `/cases/${created.body.data.case_id}`);
      expect(detail.body.data.status).toBe("DOCUMENT_UPLOAD_IN_PROGRESS");
      expect(detail.body.data.version).toBe(2);

      const login = await api({
        method: "post",
        path: "/api/auth/login",
        body: { identifier: mail.to, password: TEST_PASSWORD },
      });
      expect(login.status).toBe(200);

      const reuse = await api({
        method: "post",
        path: "/api/auth/accept-invite",
        body: { token, password: TEST_PASSWORD, confirmPassword: TEST_PASSWORD },
      });
      expect(reuse.status).toBe(401);
    });
  });

  describe("reading cases", () => {
    it("returns status, score, threshold, decision, flags and version", async () => {
      const created = await cosmo("post", "/cases", newCasePayload());
      const response = await cosmo("get", `/cases/${created.body.data.case_id}`);
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        case_id: created.body.data.case_id,
        candidate_id: created.body.data.candidate_id,
        status: "BGV_INVITED",
        version: 1,
        score: null,
        threshold: null,
        decision: null,
        critical_flags: [],
      });
      expect((await cosmo("get", "/cases/BGV-1999-999999")).status).toBe(404);
    });

    it("lists changed cases with a cursor, oldest change first", async () => {
      const since = new Date(Date.now() - 1000).toISOString();
      const createdIds = new Set<string>();
      for (let index = 0; index < 3; index += 1) {
        const created = await cosmo("post", "/cases", newCasePayload());
        createdIds.add(created.body.data.case_id);
      }

      const seen: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 50; page += 1) {
        const query = `/cases?updated_since=${encodeURIComponent(since)}&limit=1${cursor ? `&cursor=${cursor}` : ""}`;
        const response = await cosmo("get", query);
        expect(response.status).toBe(200);
        expect(response.body.data.length).toBeLessThanOrEqual(1);
        seen.push(...response.body.data.map((item: { case_id: string }) => item.case_id));
        cursor = response.body.next_cursor;
        if (!cursor) break;
      }
      expect(new Set(seen).size).toBe(seen.length);
      for (const id of createdIds) expect(seen).toContain(id);

      const future = await cosmo("get", `/cases?updated_since=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`);
      expect(future.body.data).toEqual([]);
      expect(future.body.next_cursor).toBeNull();

      expect((await cosmo("get", "/cases?cursor=not-a-cursor")).status).toBe(422);
    });
  });

  describe("closing a case", () => {
    it("closes the case, keeps its history and is idempotent", async () => {
      const created = await cosmo("post", "/cases", newCasePayload());
      const caseNumber = created.body.data.case_id as string;

      const closed = await cosmo("post", `/cases/${caseNumber}/close`, {
        reason: "candidate_withdrawn",
        note: "Accepted another offer",
      });
      expect(closed.status).toBe(200);
      expect(closed.body.data.status).toBe("CLOSED");
      expect(closed.body.data.closed_reason).toBe("candidate_withdrawn");

      const again = await cosmo("post", `/cases/${caseNumber}/close`, { reason: "candidate_rejected" });
      expect(again.status).toBe(200);
      expect(again.body.data.version).toBe(closed.body.data.version);

      const { db } = getDatabase();
      const [caseRow] = await db
        .select()
        .from(schema.bgvCases)
        .where(eq(schema.bgvCases.caseNumber, caseNumber))
        .limit(1);
      expect(caseRow!.closedAt).not.toBeNull();
      const history = await db
        .select()
        .from(schema.caseStatusHistory)
        .where(eq(schema.caseStatusHistory.caseId, caseRow!.id));
      expect(history.map((row) => row.toStatus)).toEqual(expect.arrayContaining(["BGV_INVITED", "CLOSED"]));

      const events = await outboxFor(caseNumber);
      expect(events.map((event) => event.eventType)).toEqual(["case.created", "case.closed"]);

      expect((await cosmo("post", `/cases/${caseNumber}/close`, { reason: "fired" })).status).toBe(422);
    });
  });

  describe("report link", () => {
    it("issues a 10-minute link to a read-only report", async () => {
      const created = await cosmo("post", "/cases", newCasePayload());
      const response = await cosmo("post", `/cases/${created.body.data.case_id}/report-link`);
      expect(response.status).toBe(200);

      const expiresIn = new Date(response.body.data.expires_at).getTime() - Date.now();
      expect(expiresIn).toBeGreaterThan(9 * 60 * 1000);
      expect(expiresIn).toBeLessThanOrEqual(10 * 60 * 1000);

      const url = new URL(response.body.data.url);
      const view = await api({ method: "get", path: `${url.pathname}${url.search}` });
      expect(view.status).toBe(200);
      expect(view.headers["content-type"]).toContain("text/html");
      expect(view.headers["cache-control"]).toBe("no-store");
      expect(view.text).toContain(created.body.data.case_id);
    });

    it("refuses an expired or tampered link", async () => {
      const created = await cosmo("post", "/cases", newCasePayload());
      const { db } = getDatabase();
      const [caseRow] = await db
        .select({ id: schema.bgvCases.id })
        .from(schema.bgvCases)
        .where(eq(schema.bgvCases.caseNumber, created.body.data.case_id))
        .limit(1);

      const old = await signReportLink(caseRow!.id, clientId, new Date(Date.now() - 11 * 60 * 1000));
      const expired = await api({ method: "get", path: `/api/integrations/v1/report-view?token=${old.token}` });
      expect(expired.status).toBe(401);

      const fresh = await signReportLink(caseRow!.id, clientId);
      const tampered = `${fresh.token.slice(0, -4)}AAAA`;
      const bad = await api({ method: "get", path: `/api/integrations/v1/report-view?token=${tampered}` });
      expect(bad.status).toBe(401);
    });
  });

  describe("case.created from every creation path", () => {
    it("emits case.created for self-signup, HR in CheckIQ and COSMO", async () => {
      const selfSignup = await createCandidate();
      const { db } = getDatabase();
      const [signupCase] = await db
        .select({ caseNumber: schema.bgvCases.caseNumber })
        .from(schema.bgvCases)
        .where(eq(schema.bgvCases.id, selfSignup.caseId))
        .limit(1);

      const registered = await createCandidateWithoutCase();
      const hr = await createStaff(["HR_RECRUITMENT"]);
      const hrCase = await api({
        method: "post",
        path: "/api/cases",
        token: hr.token,
        body: { candidateId: registered.candidateId, company: "Uthra Media", position: "Editor" },
      });
      expect(hrCase.status).toBe(201);

      const cosmoPayload = newCasePayload({ company: "Asguard Homes" });
      const fromCosmo = await cosmo("post", "/cases", cosmoPayload);

      const cases: [string, "checkiq" | "cosmo"][] = [
        [signupCase!.caseNumber, "checkiq"],
        [hrCase.body.data.caseNumber, "checkiq"],
        [fromCosmo.body.data.case_id, "cosmo"],
      ];
      for (const [caseNumber, source] of cases) {
        const events = await outboxFor(caseNumber);
        const created = events.find((event) => event.eventType === "case.created");
        expect(created, caseNumber).toBeTruthy();
        const payload = created!.payload as Record<string, unknown>;
        expect(payload.source).toBe(source);
        expect(payload.case_id).toBe(caseNumber);
        expect(payload.event_type).toBe("case.created");
        expect(payload.event_id).toBe(created!.id);
        expect(payload.version).toBe(1);
        expect(payload.external_ref).toBe(source === "cosmo" ? cosmoPayload.external_ref : null);
        expect(payload.candidate).toMatchObject({ email: expect.any(String), full_name: expect.any(String) });
        for (const field of ["occurred_at", "candidate_id", "status", "score", "threshold", "decision", "critical_flags", "company", "department", "position"]) {
          expect(payload, field).toHaveProperty(field);
        }
      }
    });
  });

  describe("webhook delivery", () => {
    let server: Server;
    let received: { headers: IncomingHttpHeaders; body: string }[] = [];
    let url: string;

    beforeAll(async () => {
      server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString("utf8");
        });
        req.on("end", () => {
          received.push({ headers: req.headers, body });
          res.statusCode = 204;
          res.end();
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/checkiq/webhook`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    beforeEach(() => {
      received = [];
    });

    it("signs each delivery with HMAC-SHA256 over timestamp.body, and with both secrets while rotating", async () => {
      await markAllDelivered();
      const settings = await api({
        method: "put",
        path: "/api/admin/integrations/settings",
        token: superAdmin.token,
        body: { webhookUrl: url },
      });
      expect(settings.status).toBe(200);
      const first = await api({
        method: "post",
        path: "/api/admin/integrations/settings/rotate-secret",
        token: superAdmin.token,
      });
      const secret = first.body.data.secret as string;
      expect(secret).toMatch(/^whsec_/);

      await cosmo("post", "/cases", newCasePayload());
      const run = await processDueEvents();
      expect(run.delivered).toBe(1);
      expect(received).toHaveLength(1);

      const delivery = received[0]!;
      const timestamp = delivery.headers["x-checkiq-timestamp"] as string;
      const expected = createHmac("sha256", secret).update(`${timestamp}.${delivery.body}`).digest("hex");
      expect(delivery.headers["x-checkiq-signature"]).toBe(`v1=${expected}`);
      expect(Math.abs(Number(timestamp) - Date.now() / 1000)).toBeLessThan(60);
      const event = JSON.parse(delivery.body) as Record<string, unknown>;
      expect(event.event_type).toBe("case.created");
      expect(delivery.headers["x-checkiq-event-id"]).toBe(event.event_id);

      // Rotate: deliveries are signed with the new secret and the previous one.
      const second = await api({
        method: "post",
        path: "/api/admin/integrations/settings/rotate-secret",
        token: superAdmin.token,
      });
      const newSecret = second.body.data.secret as string;
      received = [];
      await cosmo("post", "/cases", newCasePayload());
      await processDueEvents();
      const rotated = received[0]!;
      const ts = rotated.headers["x-checkiq-timestamp"] as string;
      const sign = (key: string) => createHmac("sha256", key).update(`${ts}.${rotated.body}`).digest("hex");
      expect(rotated.headers["x-checkiq-signature"]).toBe(`v1=${sign(newSecret)}, v1=${sign(secret)}`);

      const cleared = await api({
        method: "post",
        path: "/api/admin/integrations/settings/clear-previous-secret",
        token: superAdmin.token,
      });
      expect(cleared.body.data.hasPreviousSigningSecret).toBe(false);
    });

    it("retries at 1m, 5m, 15m, 1h and 6h, then dead-letters, and an admin can resend", async () => {
      await markAllDelivered();
      const created = await cosmo("post", "/cases", newCasePayload());
      const [event] = await outboxFor(created.body.data.case_id);
      const failing = async () => ({ status: 500 });

      let now = new Date(Date.now() + 1000);
      for (const delay of RETRY_DELAYS_MS) {
        const run = await processDueEvents({ now, fetchImpl: failing });
        expect(run.retried).toBe(1);
        const [row] = await getDatabase()
          .db.select()
          .from(schema.integrationOutbox)
          .where(eq(schema.integrationOutbox.id, event!.id));
        expect(row!.status).toBe("PENDING");
        expect(row!.nextAttemptAt.getTime() - now.getTime()).toBe(delay);
        // Not due yet: nothing is sent early.
        expect((await processDueEvents({ now: new Date(now.getTime() + delay - 1000), fetchImpl: failing })).retried).toBe(0);
        now = new Date(now.getTime() + delay);
      }

      const last = await processDueEvents({ now, fetchImpl: failing });
      expect(last.deadLettered).toBe(1);
      const [dead] = await getDatabase()
        .db.select()
        .from(schema.integrationOutbox)
        .where(eq(schema.integrationOutbox.id, event!.id));
      expect(dead!.status).toBe("DEAD");
      expect(dead!.attempts).toBe(6);
      expect(dead!.lastStatusCode).toBe(500);

      const list = await api({
        method: "get",
        path: "/api/admin/integrations/events?status=DEAD",
        token: superAdmin.token,
      });
      expect(list.status).toBe(200);
      expect(list.body.data.map((row: { id: string }) => row.id)).toContain(event!.id);

      const resend = await api({
        method: "post",
        path: `/api/admin/integrations/events/${event!.id}/resend`,
        token: superAdmin.token,
      });
      expect(resend.status).toBe(200);

      const delivered = await processDueEvents({ fetchImpl: async () => ({ status: 200 }) });
      expect(delivered.delivered).toBe(1);
      const [done] = await getDatabase()
        .db.select()
        .from(schema.integrationOutbox)
        .where(and(eq(schema.integrationOutbox.id, event!.id), eq(schema.integrationOutbox.status, "DELIVERED")));
      expect(done).toBeTruthy();
    });

    it("treats a network error as a failed attempt", async () => {
      await markAllDelivered();
      await cosmo("post", "/cases", newCasePayload());
      const run = await processDueEvents({
        fetchImpl: async () => {
          throw new Error("connect ECONNREFUSED");
        },
      });
      expect(run.retried).toBe(1);
    });
  });
});

describe("COSMO integration switched off", () => {
  beforeAll(async () => {
    await resetDatabase();
    setCosmoIntegrationEnabledForTests(false);
  });

  afterAll(() => {
    setCosmoIntegrationEnabledForTests(undefined);
  });

  it("answers 404 and writes nothing for the existing flows", async () => {
    const response = await api({ method: "get", path: "/api/integrations/v1/cases" });
    expect(response.status).toBe(404);

    const candidate = await createCandidate();
    expect(candidate.caseId).toBeTruthy();
    const { db } = getDatabase();
    expect(await db.select().from(schema.integrationOutbox)).toHaveLength(0);
    expect(await db.select().from(schema.integrationCaseLinks)).toHaveLength(0);
  });
});
