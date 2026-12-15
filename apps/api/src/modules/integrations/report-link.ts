import { createHmac } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { getConfig } from "../../config.js";
import { unauthenticated } from "../../lib/errors.js";

/**
 * Short-lived signed links to the read-only BGV report for COSMO.
 *
 * The token is an HS256 JWT signed with a key derived from
 * `JWT_ACCESS_SECRET` for this purpose only, with its own audience, so it can
 * never be used as an access token (and an access token is not a report link).
 * Documents are never reachable through it.
 */

export const REPORT_LINK_TTL_SECONDS = 10 * 60;
const AUDIENCE = "checkiq-report-link";

function key(): Uint8Array {
  return new Uint8Array(
    createHmac("sha256", getConfig().JWT_ACCESS_SECRET).update("checkiq:integration:report-link:v1").digest(),
  );
}

export async function signReportLink(
  caseId: string,
  clientId: string,
  now = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const issuedAt = Math.floor(now.getTime() / 1000);
  const expiresAt = new Date((issuedAt + REPORT_LINK_TTL_SECONDS) * 1000);
  const token = await new SignJWT({ cid: clientId })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(caseId)
    .setAudience(AUDIENCE)
    .setIssuer(getConfig().JWT_ISSUER)
    .setIssuedAt(issuedAt)
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(key());
  return { token, expiresAt };
}

export async function verifyReportLink(
  token: string,
  now = new Date(),
): Promise<{ caseId: string; clientId: string }> {
  try {
    const { payload } = await jwtVerify(token, key(), {
      audience: AUDIENCE,
      issuer: getConfig().JWT_ISSUER,
      algorithms: ["HS256"],
      currentDate: now,
    });
    if (!payload.sub || typeof payload.cid !== "string") throw new Error("Malformed report link");
    return { caseId: payload.sub, clientId: payload.cid };
  } catch {
    throw unauthenticated("This report link is invalid or has expired. Request a new one from COSMO.");
  }
}
