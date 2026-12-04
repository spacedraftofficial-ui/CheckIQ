import { beforeAll, describe, expect, it } from "vitest";
import {
  TINY_PNG,
  acceptConsent,
  api,
  completeProfile,
  createCandidate,
  createStaff,
  resetDatabase,
  uploadDocument,
  uploadMandatoryDocuments,
} from "./helpers.js";

interface DocumentRow {
  requirementId: string;
  status: string;
  appliesTo: string;
  applicable: boolean;
  requiredForCandidate: boolean;
  allowNotAvailable: boolean;
  notAvailableReason: string | null;
}

/**
 * Freshers and "I don't have this document": a fresher is not asked for
 * employment documents, and a candidate can say a document is not available
 * (with a reason) for anything except identity documents.
 */
describe("fresher support", () => {
  beforeAll(async () => {
    await resetDatabase();
  });

  const listDocuments = async (candidate: { caseId: string; token: string }) => {
    const response = await api({ method: "get", path: `/api/cases/${candidate.caseId}/documents`, token: candidate.token });
    expect(response.status).toBe(200);
    return response.body.data as DocumentRow[];
  };

  const markNotAvailable = (candidate: { caseId: string; token: string }, requirementId: string, reason: string) =>
    api({
      method: "put",
      path: `/api/cases/${candidate.caseId}/documents/${requirementId}/not-available`,
      token: candidate.token,
      body: { reason },
    });

  it("does not ask a fresher for employment documents, and they can submit without them", async () => {
    const candidate = await createCandidate();
    const before = await listDocuments(candidate);
    const experienceOnly = before.filter((d) => d.appliesTo === "EXPERIENCED");
    expect(experienceOnly.length).toBeGreaterThan(0);

    await completeProfile(candidate, "FRESHER");
    const after = await listDocuments(candidate);
    expect(after.some((d) => d.appliesTo === "EXPERIENCED")).toBe(false);

    await acceptConsent(candidate);
    await uploadMandatoryDocuments(candidate);
    const submitted = await api({
      method: "post",
      path: `/api/cases/${candidate.caseId}/submit`,
      token: candidate.token,
      body: { idempotencyKey: `fresher-${candidate.candidateId}`, confirmDeclaration: true },
    });
    expect(submitted.status).toBe(201);

    const admin = await createStaff(["ADMINISTRATOR"]);
    const checks = await api({ method: "get", path: `/api/cases/${candidate.caseId}/checks`, token: admin.token });
    const employment = (checks.body.data as { checkTypeCode: string; status: string }[]).filter(
      (c) => c.checkTypeCode === "EMPLOYMENT",
    );
    for (const check of employment) expect(check.status).toBe("NOT_APPLICABLE");

    const detail = await api({ method: "get", path: `/api/cases/${candidate.caseId}`, token: admin.token });
    expect(detail.body.data.experienceLevel).toBe("FRESHER");
    expect(detail.body.data.documentCompletion.percentage).toBe(100);
  });

  it("still asks an experienced candidate for employment history", async () => {
    const candidate = await createCandidate();
    await completeProfile(candidate, "EXPERIENCED");
    const docs = await listDocuments(candidate);
    expect(docs.some((d) => d.appliesTo === "EXPERIENCED" && d.requiredForCandidate)).toBe(true);
  });

  it("requires the fresher / experienced choice before submission", async () => {
    const candidate = await createCandidate();
    const readiness = await api({ method: "get", path: `/api/cases/${candidate.caseId}/readiness`, token: candidate.token });
    expect(readiness.status).toBe(200);
    expect(readiness.body.data.missing.profileFields).toContain("experienceLevel");
  });

  it("lets a candidate say they do not have a document, which counts as done", async () => {
    const candidate = await createCandidate();
    await completeProfile(candidate);
    const docs = await listDocuments(candidate);
    const target = docs.find((d) => d.requiredForCandidate && d.allowNotAvailable)!;
    expect(target).toBeDefined();

    expect((await markNotAvailable(candidate, target.requirementId, "no")).status).toBe(422);
    const ok = await markNotAvailable(candidate, target.requirementId, "Lost in a house move last year");
    expect(ok.status).toBe(200);

    const updated = (await listDocuments(candidate)).find((d) => d.requirementId === target.requirementId)!;
    expect(updated.status).toBe("NOT_AVAILABLE");
    expect(updated.notAvailableReason).toBe("Lost in a house move last year");

    // Uploading later replaces "not available".
    expect((await uploadDocument(candidate, target.requirementId, TINY_PNG, "x.png", "image/png")).status).toBe(201);
    const uploaded = (await listDocuments(candidate)).find((d) => d.requirementId === target.requirementId)!;
    expect(uploaded.status).not.toBe("NOT_AVAILABLE");
    expect(uploaded.notAvailableReason).toBeNull();
  });

  it("can be withdrawn with 'I have it now'", async () => {
    const candidate = await createCandidate();
    const target = (await listDocuments(candidate)).find((d) => d.allowNotAvailable)!;
    expect((await markNotAvailable(candidate, target.requirementId, "Not issued to me yet")).status).toBe(200);
    const withdrawn = await api({
      method: "delete",
      path: `/api/cases/${candidate.caseId}/documents/${target.requirementId}/not-available`,
      token: candidate.token,
    });
    expect(withdrawn.status).toBe(200);
    const row = (await listDocuments(candidate)).find((d) => d.requirementId === target.requirementId)!;
    expect(row.status).toBe("MISSING");
  });

  it("refuses 'not available' for identity documents such as PAN and Aadhaar", async () => {
    const candidate = await createCandidate();
    const identity = (await listDocuments(candidate)).find((d) => !d.allowNotAvailable)!;
    expect(identity).toBeDefined();
    const response = await markNotAvailable(candidate, identity.requirementId, "I do not have one at all");
    expect(response.status).toBe(422);
  });

  it("refuses 'not available' from anyone but the candidate", async () => {
    const candidate = await createCandidate();
    const other = await createCandidate();
    const admin = await createStaff(["ADMINISTRATOR"]);
    const target = (await listDocuments(candidate)).find((d) => d.allowNotAvailable)!;
    for (const token of [other.token, admin.token]) {
      const response = await markNotAvailable({ caseId: candidate.caseId, token }, target.requirementId, "Not mine to say");
      expect([403, 404]).toContain(response.status);
    }
  });

  it("refuses changes after submission, including the fresher / experienced choice", async () => {
    const candidate = await createCandidate();
    await completeProfile(candidate);
    await acceptConsent(candidate);
    await uploadMandatoryDocuments(candidate);
    const submitted = await api({
      method: "post",
      path: `/api/cases/${candidate.caseId}/submit`,
      token: candidate.token,
      body: { idempotencyKey: `fresher-lock-${candidate.candidateId}`, confirmDeclaration: true },
    });
    expect(submitted.status).toBe(201);

    const target = (await listDocuments(candidate)).find((d) => d.allowNotAvailable && d.status === "MISSING");
    if (target) {
      expect((await markNotAvailable(candidate, target.requirementId, "Too late for this now")).status).toBe(409);
    }

    const profile = await api({ method: "get", path: "/api/profile", token: candidate.token });
    const change = await api({
      method: "put",
      path: "/api/profile",
      token: candidate.token,
      body: { ...profile.body.data, experienceLevel: "FRESHER" },
    });
    expect(change.status).not.toBe(200);
  });

  it("keeps the case list percentage in line with the fresher rules", async () => {
    const candidate = await createCandidate();
    await completeProfile(candidate, "FRESHER");
    await uploadMandatoryDocuments(candidate);
    const admin = await createStaff(["ADMINISTRATOR"]);
    const list = await api({ method: "get", path: "/api/cases?pageSize=100", token: admin.token });
    const row = list.body.data.find((item: { candidateId: string }) => item.candidateId === candidate.candidateId);
    expect(row.experienceLevel).toBe("FRESHER");
    expect(Math.round(row.documentCompletion)).toBe(100);
  });
});
