import { describe, expect, it } from "vitest";
import { TINY_PNG, api, createCandidate, createStaff, uploadDocument } from "./helpers.js";

/** The operations case list shows, and can be searched by, the candidate's email. */
describe("case list", () => {
  it("includes the candidate email on each case", async () => {
    const candidate = await createCandidate();
    const admin = await createStaff(["ADMINISTRATOR"]);

    const response = await api({ method: "get", path: "/api/cases?pageSize=100", token: admin.token });
    expect(response.status).toBe(200);
    const row = response.body.data.find((item: { candidateId: string }) => item.candidateId === candidate.candidateId);
    expect(row?.candidateEmail).toBe(candidate.email);
  });

  it("never shows document completion above 100%, even with optional uploads", async () => {
    const candidate = await createCandidate();
    const admin = await createStaff(["ADMINISTRATOR"]);
    const documents = await api({ method: "get", path: `/api/cases/${candidate.caseId}/documents`, token: candidate.token });
    const all = documents.body.data as { requirementId: string; isMandatory: boolean }[];
    const mandatory = all.filter((d) => d.isMandatory);
    expect(mandatory.length).toBeGreaterThan(1);

    const listCompletion = async () => {
      const list = await api({ method: "get", path: "/api/cases?pageSize=100", token: admin.token });
      const row = list.body.data.find((item: { candidateId: string }) => item.candidateId === candidate.candidateId);
      return Math.round(row.documentCompletion);
    };
    const detailCompletion = async () => {
      const detail = await api({ method: "get", path: `/api/cases/${candidate.caseId}`, token: admin.token });
      return detail.body.data.documentCompletion.percentage as number;
    };

    // One mandatory document: partial, and the list agrees with the case page.
    expect((await uploadDocument(candidate, mandatory[0]!.requirementId, TINY_PNG, "a.png", "image/png")).status).toBe(201);
    const partial = await listCompletion();
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(100);
    expect(partial).toBe(await detailCompletion());

    // Every document, optional ones included (and one uploaded twice): exactly 100%.
    for (const document of all) {
      expect((await uploadDocument(candidate, document.requirementId, TINY_PNG, "b.png", "image/png")).status).toBe(201);
    }
    expect(await listCompletion()).toBe(100);
    expect(await detailCompletion()).toBe(100);
  });

  it("finds a case by part of the candidate email", async () => {
    const candidate = await createCandidate();
    const admin = await createStaff(["ADMINISTRATOR"]);
    // Includes "@" so it cannot match the candidate ID or name, only the email.
    const fragment = `${candidate.email.split("@")[0]!}@example`;

    const response = await api({
      method: "get",
      path: `/api/cases?search=${encodeURIComponent(fragment)}`,
      token: admin.token,
    });
    expect(response.status).toBe(200);
    const emails = response.body.data.map((item: { candidateEmail: string }) => item.candidateEmail);
    expect(emails).toContain(candidate.email);
  });
});
