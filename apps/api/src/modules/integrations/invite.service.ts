import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { getConfig } from "../../config.js";
import { getDatabase, schema } from "../../db/client.js";
import type { Tx } from "../../db/types.js";
import { randomToken, sha256 } from "../../lib/crypto.js";
import { unauthenticated, validationError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { getLogger } from "../../lib/logger.js";
import { nextSequence } from "../../lib/sequence.js";
import { recordAudit } from "../../services/audit.service.js";
import { affectedRows, transitionCase } from "../../services/case.service.js";
import { sendEmail } from "../../services/email.service.js";
import { hashPassword } from "../auth/auth.service.js";
import { escapeHtml } from "../auth/otp.js";

/**
 * Candidates invited through COSMO.
 *
 * COSMO never chooses a Candidate ID: CheckIQ allocates the next
 * `CIQ-YYYY-NNNNNN` and emails the candidate their ID with a one-time
 * set-password link. Setting the password verifies the email address and
 * moves the invited case to `DOCUMENT_UPLOAD_IN_PROGRESS`.
 */

/** Allocates the next free `CIQ-YYYY-NNNNNN`, skipping IDs a candidate typed in at signup. */
export async function nextCandidateId(tx: Tx, now = new Date()): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const sequence = await nextSequence("candidate_id");
    const candidateId = `CIQ-${now.getUTCFullYear()}-${String(sequence).padStart(6, "0")}`;
    const [taken] = await tx
      .select({ id: schema.candidateProfiles.id })
      .from(schema.candidateProfiles)
      .where(eq(schema.candidateProfiles.candidateId, candidateId))
      .limit(1);
    if (!taken) return candidateId;
  }
  throw new Error("Could not allocate a free Candidate ID");
}

/** Creates a single-use invite token. Earlier unused invites for the user stop working. */
export async function issueInvite(tx: Tx, userId: string, caseId: string): Promise<string> {
  const token = randomToken(32);
  await tx
    .update(schema.candidateInvites)
    .set({ usedAt: new Date() })
    .where(and(eq(schema.candidateInvites.userId, userId), isNull(schema.candidateInvites.usedAt)));
  await tx.insert(schema.candidateInvites).values({
    id: newId(),
    userId,
    caseId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + getConfig().INTEGRATION_INVITE_TTL_HOURS * 60 * 60 * 1000),
  });
  return token;
}

/**
 * True when the user was invited through COSMO and has not activated the
 * account yet (never verified their email and never signed in).
 */
export async function hasPendingInvite(tx: Tx, userId: string): Promise<boolean> {
  const [invite] = await tx
    .select({ id: schema.candidateInvites.id })
    .from(schema.candidateInvites)
    .where(eq(schema.candidateInvites.userId, userId))
    .limit(1);
  if (!invite) return false;
  const [user] = await tx
    .select({ isEmailVerified: schema.users.isEmailVerified, lastLoginAt: schema.users.lastLoginAt })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  return Boolean(user) && !user!.isEmailVerified && !user!.lastLoginAt;
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

export interface InviteEmail {
  to: string;
  subject: string;
  html: string;
  kind: "invite" | "new_case";
  candidateId: string;
  caseNumber: string;
  link: string;
}

/**
 * Emails sent while email delivery is off are kept here (never in production)
 * so tests and local development can see exactly what the candidate receives.
 * The link is a credential, so it is never written to the log.
 */
const devMailbox: InviteEmail[] = [];

export function getDevMailbox(): readonly InviteEmail[] {
  return devMailbox;
}

export function clearDevMailbox(): void {
  devMailbox.length = 0;
}

export function publicBaseUrl(requestOrigin: string | null): string {
  const configured = getConfig().PUBLIC_APP_URL?.trim();
  return (configured && configured.length > 0 ? configured : requestOrigin ?? "").replace(/\/+$/, "");
}

export async function sendCandidateEmail(input: {
  kind: "invite" | "new_case";
  to: string;
  fullName: string;
  candidateId: string;
  caseNumber: string;
  company: string | null;
  link: string;
}): Promise<boolean> {
  const name = escapeHtml(input.fullName);
  const company = input.company ? ` for ${escapeHtml(input.company)}` : "";
  const subject =
    input.kind === "invite"
      ? "Complete your background verification"
      : "A new background verification has been opened";
  const action =
    input.kind === "invite"
      ? `<p>Set your password to start. This link works once and expires in ${getConfig().INTEGRATION_INVITE_TTL_HOURS} hours:</p>`
      : `<p>Sign in with your existing password to upload your documents:</p>`;
  const html = [
    `<p>Hello ${name},</p>`,
    `<p>You have been asked to complete a background verification${company}.</p>`,
    `<p>Your Candidate ID: <strong>${escapeHtml(input.candidateId)}</strong><br/>`,
    `Case ID: <strong>${escapeHtml(input.caseNumber)}</strong></p>`,
    action,
    `<p><a href="${escapeHtml(input.link)}">${escapeHtml(input.link)}</a></p>`,
    `<p>If you were not expecting this email, you can ignore it.</p>`,
  ].join("\n");

  const config = getConfig();
  if (!config.EMAIL_ENABLED) {
    if (config.NODE_ENV !== "production") {
      devMailbox.push({
        to: input.to,
        subject,
        html,
        kind: input.kind,
        candidateId: input.candidateId,
        caseNumber: input.caseNumber,
        link: input.link,
      });
    }
    getLogger().info(
      { kind: input.kind, caseNumber: input.caseNumber },
      "candidate email not sent: email delivery is disabled",
    );
    return false;
  }

  const result = await sendEmail({ to: input.to, subject, html });
  if (!result.delivered) {
    getLogger().warn({ kind: input.kind, caseNumber: input.caseNumber, error: result.error }, "candidate email failed");
  }
  return result.delivered;
}

// ---------------------------------------------------------------------------
// Accepting an invite
// ---------------------------------------------------------------------------

export async function acceptInvite(
  token: string,
  password: string,
  confirmPassword: string,
  context: { ipAddress?: string | null; userAgent?: string | null; requestId?: string | null },
): Promise<{ email: string; candidateId: string }> {
  if (password !== confirmPassword) throw validationError("The passwords do not match.");

  const { db } = getDatabase();
  const now = new Date();
  const [invite] = await db
    .select()
    .from(schema.candidateInvites)
    .where(
      and(
        eq(schema.candidateInvites.tokenHash, sha256(token)),
        isNull(schema.candidateInvites.usedAt),
        gt(schema.candidateInvites.expiresAt, now),
      ),
    )
    .limit(1);
  if (!invite) {
    throw unauthenticated("This link is invalid or has expired. Ask HR to send a new invitation, or use Forgot password.");
  }

  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, invite.userId)).limit(1);
  if (!user || !user.isActive || user.deletedAt) {
    throw unauthenticated("This account is not active.");
  }
  const [profile] = await db
    .select()
    .from(schema.candidateProfiles)
    .where(eq(schema.candidateProfiles.userId, user.id))
    .limit(1);
  if (!profile) throw unauthenticated("This account is not a candidate account.");

  const passwordHash = await hashPassword(password);

  await db.transaction(async (tx) => {
    const claimed = await tx
      .update(schema.candidateInvites)
      .set({ usedAt: now })
      .where(and(eq(schema.candidateInvites.id, invite.id), isNull(schema.candidateInvites.usedAt)));
    if (affectedRows(claimed) === 0) throw unauthenticated("This link has already been used.");

    await tx
      .update(schema.users)
      .set({
        passwordHash,
        isEmailVerified: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
        sessionEpoch: user.sessionEpoch + 1,
      })
      .where(eq(schema.users.id, user.id));

    const invited = await tx
      .select({ id: schema.bgvCases.id })
      .from(schema.bgvCases)
      .where(
        and(
          eq(schema.bgvCases.profileId, profile.id),
          inArray(schema.bgvCases.status, ["BGV_INVITED", "REGISTRATION_PENDING"]),
        ),
      );
    for (const row of invited) {
      await transitionCase(tx, {
        caseId: row.id,
        to: "DOCUMENT_UPLOAD_IN_PROGRESS",
        actor: { userId: null, fullName: null, role: "SYSTEM", ...context },
        reason: "Candidate accepted the invitation and set a password",
      });
    }

    await recordAudit(
      {
        action: "CANDIDATE_INVITE_ACCEPTED",
        actorId: user.id,
        actorName: user.fullName,
        actorRole: "CANDIDATE",
        entityType: "user",
        entityId: user.id,
        candidateId: profile.candidateId,
        newValue: { activatedCases: invited.length },
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
        requestId: context.requestId ?? null,
      },
      tx,
    );
  });

  return { email: user.email, candidateId: profile.candidateId };
}
