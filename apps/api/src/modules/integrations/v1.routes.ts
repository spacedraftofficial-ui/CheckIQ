import {
  integrationCaseIdSchema,
  integrationCaseListQuerySchema,
  integrationCloseCaseSchema,
  integrationCreateCaseSchema,
  type IntegrationCaseListQuery,
  type IntegrationCaseSummary,
  type IntegrationCloseCaseRequest,
  type IntegrationCreateCaseRequest,
} from "@checkiq/contracts";
import { and, asc, eq, gt, gte, inArray, or, type SQL } from "drizzle-orm";
import { Router, type Request } from "express";
import { z } from "zod";
import { getDatabase, schema } from "../../db/client.js";
import { conflict, notFound, validationError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { randomToken } from "../../lib/crypto.js";
import { validate } from "../../middleware/validate.js";
import { recordAudit } from "../../services/audit.service.js";
import {
  createCaseForProfile,
  OPEN_CASE_STATUSES,
  resolveDefaultPackageId,
  transitionCase,
} from "../../services/case.service.js";
import { getJsonConfig } from "../../services/config.service.js";
import { hashPassword } from "../auth/auth.service.js";
import { escapeHtml } from "../auth/otp.js";
import { INTEGRATION_ACTOR } from "../cases/case-state.js";
import { buildBgvReport } from "../reports/report.service.js";
import { buildCaseSummary, ensureCaseLink } from "./events.js";
import {
  hasPendingInvite,
  issueInvite,
  nextCandidateId,
  publicBaseUrl,
  sendCandidateEmail,
} from "./invite.service.js";
import { auditIntegrationCall, integrationAuth, integrationRateLimit, requireIntegrationEnabled } from "./keys.js";
import { signReportLink, verifyReportLink } from "./report-link.js";

/**
 * `/api/integrations/v1/*` — the COSMO HR integration API.
 * The contract is documented in `docs/11-cosmo-integration.md`.
 */
export const integrationsV1Router = Router();

integrationsV1Router.use(requireIntegrationEnabled);

/** Default aliases for COSMO's company names; overridable in system config. */
export const DEFAULT_COMPANY_ALIASES: Record<string, string> = {
  Woodify: "Woodify Homes",
};

function requestOrigin(req: Request): string {
  return `${req.protocol}://${req.get("host") ?? "localhost"}`;
}

function isDuplicateEntry(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if ((current as { code?: string }).code === "ER_DUP_ENTRY") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

async function normaliseCompany(company: string): Promise<string> {
  const aliases = await getJsonConfig<Record<string, string>>(
    "integration.cosmo.company_aliases",
    DEFAULT_COMPANY_ALIASES,
  );
  const match = Object.entries(aliases).find(([alias]) => alias.toLowerCase() === company.toLowerCase());
  return match ? match[1] : company;
}

async function findCaseByNumber(caseNumber: string) {
  const { db } = getDatabase();
  const [row] = await db
    .select({ id: schema.bgvCases.id, status: schema.bgvCases.status, caseNumber: schema.bgvCases.caseNumber })
    .from(schema.bgvCases)
    .where(eq(schema.bgvCases.caseNumber, caseNumber))
    .limit(1);
  if (!row) throw notFound("Case not found");
  return row;
}

async function summaryOrThrow(caseId: string): Promise<IntegrationCaseSummary> {
  const summary = await buildCaseSummary(getDatabase().db, caseId);
  if (!summary) throw notFound("Case not found");
  return summary;
}

async function findLinkByRef(externalRef: string) {
  const { db } = getDatabase();
  const [link] = await db
    .select()
    .from(schema.integrationCaseLinks)
    .where(eq(schema.integrationCaseLinks.externalRef, externalRef))
    .limit(1);
  return link ?? null;
}

function createResponse(summary: IntegrationCaseSummary, extra: Record<string, unknown>) {
  return {
    data: {
      candidate_id: summary.candidate_id,
      case_id: summary.case_id,
      status: summary.status,
      version: summary.version,
      ...extra,
    },
  };
}

const keyAuthed = [integrationAuth, integrationRateLimit, auditIntegrationCall];
const caseParams = z.object({ caseId: integrationCaseIdSchema });

/**
 * POST /api/integrations/v1/cases
 *
 * Idempotent on `external_ref`. Reuses the candidate with the same email, or
 * creates an invited candidate with the next Candidate ID.
 */
integrationsV1Router.post(
  "/cases",
  ...keyAuthed,
  validate({ body: integrationCreateCaseSchema }),
  async (req, res) => {
    const body = req.body as IntegrationCreateCaseRequest;
    const client = req.integrationClient!;
    const { db } = getDatabase();

    const replay = await findLinkByRef(body.external_ref);
    if (replay) {
      res.status(200).json(createResponse(await summaryOrThrow(replay.caseId), { created: false }));
      return;
    }

    const packageId = body.package_id ?? (await resolveDefaultPackageId(db));
    const [pkg] = await db
      .select({ id: schema.bgvPackages.id, isActive: schema.bgvPackages.isActive })
      .from(schema.bgvPackages)
      .where(eq(schema.bgvPackages.id, packageId))
      .limit(1);
    if (!pkg || !pkg.isActive) throw validationError("The requested BGV package does not exist or is inactive.");

    const company = await normaliseCompany(body.company);
    const emailNormalized = body.candidate.email.trim().toLowerCase();
    const actor = {
      ipAddress: req.ipAddress ?? null,
      userAgent: req.userAgent ?? null,
      requestId: req.requestId,
    };

    type Outcome =
      | { kind: "created"; caseId: string; email: { kind: "invite" | "new_case"; token: string | null } }
      | { kind: "linked"; caseId: string };

    let outcome: Outcome;
    try {
      outcome = await db.transaction(async (tx): Promise<Outcome> => {
        const [user] = await tx
          .select()
          .from(schema.users)
          .where(eq(schema.users.emailNormalized, emailNormalized))
          .limit(1);

        let profileId: string;
        let invite: boolean;

        if (user) {
          const [profile] = await tx
            .select({ id: schema.candidateProfiles.id })
            .from(schema.candidateProfiles)
            .where(eq(schema.candidateProfiles.userId, user.id))
            .limit(1);
          if (!profile || user.deletedAt || !user.isActive) {
            throw conflict("This email address belongs to an account that cannot receive a BGV case.");
          }
          profileId = profile.id;

          // One open case per candidate per package.
          const [open] = await tx
            .select({ id: schema.bgvCases.id, caseNumber: schema.bgvCases.caseNumber })
            .from(schema.bgvCases)
            .where(
              and(
                eq(schema.bgvCases.profileId, profileId),
                eq(schema.bgvCases.packageId, packageId),
                inArray(schema.bgvCases.status, OPEN_CASE_STATUSES),
              ),
            )
            .limit(1);
          if (open) {
            const [link] = await tx
              .select()
              .from(schema.integrationCaseLinks)
              .where(eq(schema.integrationCaseLinks.caseId, open.id))
              .limit(1);
            if (link?.externalRef) {
              throw conflict(
                "This candidate already has an open case for this package, linked to another COSMO application.",
                { case_id: open.caseNumber, external_ref: link.externalRef },
              );
            }
            // A case the candidate or HR started in CheckIQ: link it to this application.
            await ensureCaseLink(tx, open.id, "checkiq");
            const now = new Date();
            await tx
              .update(schema.integrationCaseLinks)
              .set({ externalRef: body.external_ref, updatedAt: now })
              .where(eq(schema.integrationCaseLinks.caseId, open.id));
            await tx.update(schema.bgvCases).set({ updatedAt: now }).where(eq(schema.bgvCases.id, open.id));
            await recordAudit(
              {
                action: "INTEGRATION_CASE_LINKED",
                actorName: client.name,
                actorRole: INTEGRATION_ACTOR,
                entityType: "bgv_case",
                entityId: open.id,
                caseId: open.id,
                newValue: { externalRef: body.external_ref },
                ...actor,
              },
              tx,
            );
            return { kind: "linked", caseId: open.id };
          }
          invite = await hasPendingInvite(tx, user.id);
        } else {
          const userId = newId();
          await tx.insert(schema.users).values({
            id: userId,
            email: body.candidate.email.trim(),
            emailNormalized,
            // Unusable until the candidate sets a password from the invite.
            passwordHash: await hashPassword(randomToken(32)),
            fullName: body.candidate.full_name,
            mobile: body.candidate.mobile,
          });
          await tx.insert(schema.userRoles).values({ userId, roleCode: "CANDIDATE", assignedBy: null });
          profileId = newId();
          const candidateId = await nextCandidateId(tx);
          await tx.insert(schema.candidateProfiles).values({
            id: profileId,
            userId,
            candidateId,
            fullName: body.candidate.full_name,
            email: body.candidate.email.trim(),
            mobile: body.candidate.mobile,
          });
          await recordAudit(
            {
              action: "USER_CREATED",
              actorName: client.name,
              actorRole: INTEGRATION_ACTOR,
              entityType: "user",
              entityId: userId,
              candidateId,
              newValue: { email: emailNormalized, role: "CANDIDATE", invited: true },
              ...actor,
            },
            tx,
          );
          invite = true;
        }

        const caseId = await createCaseForProfile(tx, {
          profileId,
          packageId,
          company,
          department: body.department ?? null,
          position: body.position ?? null,
          initialStatus: invite ? "BGV_INVITED" : "DOCUMENT_UPLOAD_IN_PROGRESS",
          source: "cosmo",
          externalRef: body.external_ref,
        });

        const [owner] = await tx
          .select({ userId: schema.candidateProfiles.userId, candidateId: schema.candidateProfiles.candidateId })
          .from(schema.candidateProfiles)
          .where(eq(schema.candidateProfiles.id, profileId))
          .limit(1);
        const token = invite ? await issueInvite(tx, owner!.userId, caseId) : null;

        await recordAudit(
          {
            action: "CASE_CREATED",
            actorName: client.name,
            actorRole: INTEGRATION_ACTOR,
            entityType: "bgv_case",
            entityId: caseId,
            caseId,
            candidateId: owner!.candidateId,
            newValue: { status: invite ? "BGV_INVITED" : "DOCUMENT_UPLOAD_IN_PROGRESS", externalRef: body.external_ref },
            ...actor,
          },
          tx,
        );
        if (invite) {
          await recordAudit(
            {
              action: "CANDIDATE_INVITED",
              actorName: client.name,
              actorRole: INTEGRATION_ACTOR,
              entityType: "user",
              entityId: owner!.userId,
              caseId,
              candidateId: owner!.candidateId,
              ...actor,
            },
            tx,
          );
        }
        return { kind: "created", caseId, email: { kind: invite ? "invite" : "new_case", token } };
      });
    } catch (error) {
      // A concurrent request with the same external_ref won the race.
      if (isDuplicateEntry(error)) {
        const winner = await findLinkByRef(body.external_ref);
        if (winner) {
          res.status(200).json(createResponse(await summaryOrThrow(winner.caseId), { created: false }));
          return;
        }
        throw conflict("A candidate with this email address was created at the same time. Retry the request.");
      }
      throw error;
    }

    const summary = await summaryOrThrow(outcome.caseId);
    if (outcome.kind === "linked") {
      res.status(200).json(createResponse(summary, { created: false, linked_existing: true }));
      return;
    }

    const base = publicBaseUrl(requestOrigin(req));
    const link =
      outcome.email.kind === "invite"
        ? `${base}/accept-invite?token=${encodeURIComponent(outcome.email.token ?? "")}`
        : `${base}/login`;
    const emailSent = await sendCandidateEmail({
      kind: outcome.email.kind,
      to: summary.candidate.email,
      fullName: summary.candidate.full_name,
      candidateId: summary.candidate_id,
      caseNumber: summary.case_id,
      company: summary.company,
      link,
    });

    res.status(201).json(createResponse(summary, { created: true, invite_email_sent: emailSent }));
  },
);

/**
 * GET /api/integrations/v1/cases?updated_since=&cursor=&limit=
 *
 * Cases changed since a time, oldest change first, paged by an opaque cursor.
 */
integrationsV1Router.get(
  "/cases",
  ...keyAuthed,
  validate({ query: integrationCaseListQuerySchema }),
  async (req, res) => {
    const query = req.query as unknown as IntegrationCaseListQuery;
    const { db } = getDatabase();
    const conditions: SQL[] = [];

    if (query.updated_since) {
      // `updated_at` is stored to the second: compare from the start of that second.
      const since = new Date(query.updated_since);
      since.setMilliseconds(0);
      conditions.push(gte(schema.bgvCases.updatedAt, since));
    }
    if (query.cursor) {
      let decoded: { t: string; id: string };
      try {
        decoded = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")) as { t: string; id: string };
        if (typeof decoded.t !== "string" || typeof decoded.id !== "string") throw new Error("bad cursor");
      } catch {
        throw validationError("The cursor is not valid.");
      }
      const at = new Date(decoded.t);
      conditions.push(
        or(
          gt(schema.bgvCases.updatedAt, at),
          and(eq(schema.bgvCases.updatedAt, at), gt(schema.bgvCases.id, decoded.id)),
        )!,
      );
    }

    const rows = await db
      .select({ id: schema.bgvCases.id, updatedAt: schema.bgvCases.updatedAt })
      .from(schema.bgvCases)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(schema.bgvCases.updatedAt), asc(schema.bgvCases.id))
      .limit(query.limit + 1);

    const page = rows.slice(0, query.limit);
    const data: IntegrationCaseSummary[] = [];
    for (const row of page) {
      const summary = await buildCaseSummary(db, row.id);
      if (summary) data.push(summary);
    }
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > query.limit && last
        ? Buffer.from(JSON.stringify({ t: last.updatedAt.toISOString(), id: last.id }), "utf8").toString("base64url")
        : null;

    res.status(200).json({ data, next_cursor: nextCursor });
  },
);

/** GET /api/integrations/v1/cases/:caseId */
integrationsV1Router.get(
  "/cases/:caseId",
  ...keyAuthed,
  validate({ params: caseParams }),
  async (req, res) => {
    const row = await findCaseByNumber(String(req.params.caseId));
    res.status(200).json({ data: await summaryOrThrow(row.id) });
  },
);

/**
 * POST /api/integrations/v1/cases/:caseId/close
 *
 * COSMO closes the case when the candidate is rejected or withdraws. History is
 * kept; closing an already closed case returns it unchanged.
 */
integrationsV1Router.post(
  "/cases/:caseId/close",
  ...keyAuthed,
  validate({ params: caseParams, body: integrationCloseCaseSchema }),
  async (req, res) => {
    const body = req.body as IntegrationCloseCaseRequest;
    const client = req.integrationClient!;
    const row = await findCaseByNumber(String(req.params.caseId));

    if (row.status !== "CLOSED") {
      const { db } = getDatabase();
      const now = new Date();
      await db.transaction(async (tx) => {
        await ensureCaseLink(tx, row.id, "checkiq");
        await tx
          .update(schema.integrationCaseLinks)
          .set({ closedReason: body.reason, closedNote: body.note ?? null })
          .where(eq(schema.integrationCaseLinks.caseId, row.id));
        await transitionCase(tx, {
          caseId: row.id,
          to: "CLOSED",
          actor: {
            userId: null,
            fullName: client.name,
            role: INTEGRATION_ACTOR,
            ipAddress: req.ipAddress ?? null,
            userAgent: req.userAgent ?? null,
            requestId: req.requestId,
          },
          reason: `Closed by COSMO: ${body.reason}${body.note ? ` — ${body.note}` : ""}`,
          metadata: { source: "cosmo", reason: body.reason },
          patch: { closedAt: now },
        });
      });
    }

    res.status(200).json({ data: await summaryOrThrow(row.id) });
  },
);

/**
 * POST /api/integrations/v1/cases/:caseId/report-link
 *
 * A signed link to a read-only report page, valid for 10 minutes.
 */
integrationsV1Router.post(
  "/cases/:caseId/report-link",
  ...keyAuthed,
  validate({ params: caseParams }),
  async (req, res) => {
    const client = req.integrationClient!;
    const row = await findCaseByNumber(String(req.params.caseId));
    const { token, expiresAt } = await signReportLink(row.id, client.id);
    await recordAudit({
      action: "INTEGRATION_REPORT_LINK_ISSUED",
      actorName: client.name,
      actorRole: INTEGRATION_ACTOR,
      entityType: "bgv_case",
      entityId: row.id,
      caseId: row.id,
      newValue: { expiresAt: expiresAt.toISOString() },
      ipAddress: req.ipAddress ?? null,
      userAgent: req.userAgent ?? null,
      requestId: req.requestId,
    });
    const url = `${publicBaseUrl(requestOrigin(req))}/api/integrations/v1/report-view?token=${encodeURIComponent(token)}`;
    res.status(200).json({ data: { url, expires_at: expiresAt.toISOString() } });
  },
);

/**
 * GET /api/integrations/v1/report-view?token=
 *
 * Opened in a browser by COSMO HR. The signed token is the only credential.
 * Shows outcomes only: no documents, no check remarks.
 */
integrationsV1Router.get(
  "/report-view",
  validate({ query: z.object({ token: z.string().min(20).max(2000) }) }),
  async (req, res) => {
    const { token } = req.query as unknown as { token: string };
    const { caseId, clientId } = await verifyReportLink(token);
    const [client] = await getDatabase()
      .db.select({ name: schema.integrationClients.name, revokedAt: schema.integrationClients.revokedAt })
      .from(schema.integrationClients)
      .where(eq(schema.integrationClients.id, clientId))
      .limit(1);
    if (!client || client.revokedAt) throw notFound("Report not found");

    const report = await buildBgvReport(caseId, { userId: null, fullName: client.name, role: INTEGRATION_ACTOR });
    await recordAudit({
      action: "INTEGRATION_REPORT_VIEWED",
      actorName: client.name,
      actorRole: INTEGRATION_ACTOR,
      entityType: "bgv_report",
      entityId: report.reportId,
      caseId,
      ipAddress: req.ipAddress ?? null,
      userAgent: req.userAgent ?? null,
      requestId: req.requestId,
    });

    const e = (value: string | number | null | undefined) => escapeHtml(value === null || value === undefined ? "—" : String(value));
    const checks = report.verificationResults
      .map((check) => `<tr><td>${e(check.label)}</td><td>${e(check.status)}</td><td>${e(check.outcomeCode)}</td></tr>`)
      .join("");
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="robots" content="noindex"/><title>BGV report ${e(report.caseNumber)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#1f2937}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #e5e7eb;padding:.4rem .6rem;text-align:left}
th{background:#f9fafb}dl{display:grid;grid-template-columns:max-content 1fr;gap:.3rem 1rem}dt{font-weight:600}</style>
</head><body>
<h1>Background verification report</h1>
<dl>
<dt>Report</dt><dd>${e(report.reportNumber)}</dd>
<dt>Case ID</dt><dd>${e(report.caseNumber)}</dd>
<dt>Candidate ID</dt><dd>${e(report.candidateId)}</dd>
<dt>Candidate</dt><dd>${e(report.candidateName)}</dd>
<dt>Company</dt><dd>${e(report.company)}</dd>
<dt>Position</dt><dd>${e(report.position)}</dd>
<dt>Package</dt><dd>${e(report.packageName)}</dd>
<dt>Score</dt><dd>${e(report.finalScore)}</dd>
<dt>Eligibility</dt><dd>${e(report.eligibilityResult)}</dd>
<dt>Approved by</dt><dd>${e(report.approverName)}</dd>
<dt>Approved at</dt><dd>${e(report.approvalTimestamp)}</dd>
</dl>
<h2>Checks</h2>
<table><thead><tr><th>Check</th><th>Status</th><th>Outcome</th></tr></thead><tbody>${checks}</tbody></table>
<p><small>Generated ${e(report.generatedAt)}. This link expires 10 minutes after it was issued.</small></p>
</body></html>`;

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    res.status(200).type("html").send(html);
  },
);
