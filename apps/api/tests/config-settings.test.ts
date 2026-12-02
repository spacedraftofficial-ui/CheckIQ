import { describe, expect, it } from "vitest";
import { api, createStaff } from "./helpers.js";

/** The Settings page saves through PATCH /api/admin/config/:key; bad values are refused. */
describe("settings validation", () => {
  const patch = async (token: string, key: string, value: string) =>
    api({ method: "patch", path: `/api/admin/config/${encodeURIComponent(key)}`, token, body: { value } });

  it("refuses anything but true/false for an on/off setting", async () => {
    const admin = await createStaff(["SUPER_ADMINISTRATOR"]);
    const bad = await patch(admin.token, "submission.require_consent", "yes");
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toMatch(/on or off/);

    const good = await patch(admin.token, "submission.require_consent", "true");
    expect(good.status).toBe(200);
  });

  it("refuses a code lifetime outside 5 minutes to 24 hours", async () => {
    const admin = await createStaff(["SUPER_ADMINISTRATOR"]);
    expect((await patch(admin.token, "email_verification.token_ttl_minutes", "abc")).status).toBe(422);
    expect((await patch(admin.token, "email_verification.token_ttl_minutes", "0")).status).toBe(422);
    expect((await patch(admin.token, "email_verification.token_ttl_minutes", "5000")).status).toBe(422);
    expect((await patch(admin.token, "email_verification.token_ttl_minutes", "60")).status).toBe(200);
  });

  it("refuses an invalid support email and an invalid Candidate ID rule", async () => {
    const admin = await createStaff(["SUPER_ADMINISTRATOR"]);
    expect((await patch(admin.token, "support.contact_email", "not-an-email")).status).toBe(422);
    expect((await patch(admin.token, "support.contact_email", "")).status).toBe(200);
    expect((await patch(admin.token, "candidate_id.pattern", "([")).status).toBe(422);
    expect((await patch(admin.token, "candidate_id.pattern", "")).status).toBe(422);
  });
});
