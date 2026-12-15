import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDatabase, schema } from "../../db/client.js";
import { decryptSensitive, encryptSensitive, randomToken } from "../../lib/crypto.js";

/**
 * COSMO webhook settings: the receiver URL and the signing secret.
 *
 * The secret has a current and a previous value so it can be rotated without
 * dropping events: while a previous secret exists, each delivery carries a
 * signature for both, and COSMO accepts either.
 */

export const SETTINGS_ID = "cosmo";

export interface WebhookSettings {
  webhookUrl: string | null;
  currentSecret: string | null;
  previousSecret: string | null;
  secretRotatedAt: Date | null;
}

export async function loadWebhookSettings(): Promise<WebhookSettings> {
  const { db } = getDatabase();
  const [row] = await db
    .select()
    .from(schema.integrationSettings)
    .where(eq(schema.integrationSettings.id, SETTINGS_ID))
    .limit(1);
  return {
    webhookUrl: row?.webhookUrl ?? null,
    currentSecret: row?.secretCurrentEncrypted ? decryptSensitive(row.secretCurrentEncrypted) : null,
    previousSecret: row?.secretPreviousEncrypted ? decryptSensitive(row.secretPreviousEncrypted) : null,
    secretRotatedAt: row?.secretRotatedAt ?? null,
  };
}

async function ensureRow(): Promise<void> {
  const { db } = getDatabase();
  await db
    .insert(schema.integrationSettings)
    .values({ id: SETTINGS_ID })
    .onDuplicateKeyUpdate({ set: { id: SETTINGS_ID } });
}

export async function saveWebhookUrl(webhookUrl: string | null, userId: string): Promise<void> {
  await ensureRow();
  const { db } = getDatabase();
  await db
    .update(schema.integrationSettings)
    .set({ webhookUrl, updatedBy: userId, updatedAt: new Date() })
    .where(eq(schema.integrationSettings.id, SETTINGS_ID));
}

/** Generates a new current secret; the old current one becomes the previous one. */
export async function rotateSigningSecret(userId: string): Promise<string> {
  await ensureRow();
  const settings = await loadWebhookSettings();
  const secret = `whsec_${randomToken(32)}`;
  const { db } = getDatabase();
  await db
    .update(schema.integrationSettings)
    .set({
      secretCurrentEncrypted: encryptSensitive(secret),
      secretPreviousEncrypted: settings.currentSecret ? encryptSensitive(settings.currentSecret) : null,
      secretRotatedAt: new Date(),
      updatedBy: userId,
      updatedAt: new Date(),
    })
    .where(eq(schema.integrationSettings.id, SETTINGS_ID));
  return secret;
}

/** Ends the rotation window: only the current secret signs from now on. */
export async function clearPreviousSecret(userId: string): Promise<void> {
  await ensureRow();
  const { db } = getDatabase();
  await db
    .update(schema.integrationSettings)
    .set({ secretPreviousEncrypted: null, updatedBy: userId, updatedAt: new Date() })
    .where(eq(schema.integrationSettings.id, SETTINGS_ID));
}

/** `hex(HMAC-SHA256(secret, timestamp + "." + rawBody))` */
export function computeSignature(secret: string, timestamp: string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
}

/** The `X-CheckIQ-Signature` header value: `v1=<current>[, v1=<previous>]`. */
export function signatureHeader(
  secrets: { current: string; previous: string | null },
  timestamp: string,
  rawBody: string,
): string {
  const parts = [`v1=${computeSignature(secrets.current, timestamp, rawBody)}`];
  if (secrets.previous) parts.push(`v1=${computeSignature(secrets.previous, timestamp, rawBody)}`);
  return parts.join(", ");
}
