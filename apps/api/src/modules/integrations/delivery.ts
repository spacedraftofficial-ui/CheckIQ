import { and, asc, eq, isNull, lte, or } from "drizzle-orm";
import { getConfig } from "../../config.js";
import { getDatabase, schema } from "../../db/client.js";
import { getLogger } from "../../lib/logger.js";
import { recordAudit } from "../../services/audit.service.js";
import { affectedRows } from "../../services/case.service.js";
import { isCosmoIntegrationEnabled } from "./flag.js";
import { loadWebhookSettings, signatureHeader } from "./settings.js";

/**
 * Webhook delivery from the transactional outbox.
 *
 * A failed delivery is retried after 1 minute, 5 minutes, 15 minutes, 1 hour
 * and 6 hours (six attempts in all), then dead-lettered. Any 2xx response
 * means delivered. Dead letters are listed in Settings with a "resend" action.
 *
 * Each row is claimed with a conditional update on `locked_until` before it is
 * sent, so even two processes cannot send the same event at the same time.
 */

export const RETRY_DELAYS_MS = [
  60 * 1000,
  5 * 60 * 1000,
  15 * 60 * 1000,
  60 * 60 * 1000,
  6 * 60 * 60 * 1000,
] as const;
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

const CLAIM_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 10 * 1000;

export type FetchLike = (url: string, init: RequestInit) => Promise<{ status: number }>;

export interface DeliveryRunResult {
  delivered: number;
  retried: number;
  deadLettered: number;
}

export interface DeliveryRunOptions {
  now?: Date;
  limit?: number;
  fetchImpl?: FetchLike;
}

export async function processDueEvents(options: DeliveryRunOptions = {}): Promise<DeliveryRunResult> {
  const result: DeliveryRunResult = { delivered: 0, retried: 0, deadLettered: 0 };
  if (!isCosmoIntegrationEnabled()) return result;

  const settings = await loadWebhookSettings();
  // Nothing is attempted (and no attempt is used up) until COSMO's URL and a
  // signing secret are configured.
  if (!settings.webhookUrl || !settings.currentSecret) return result;

  const now = options.now ?? new Date();
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const { db } = getDatabase();

  const due = await db
    .select()
    .from(schema.integrationOutbox)
    .where(
      and(
        eq(schema.integrationOutbox.status, "PENDING"),
        lte(schema.integrationOutbox.nextAttemptAt, now),
        or(isNull(schema.integrationOutbox.lockedUntil), lte(schema.integrationOutbox.lockedUntil, now)),
      ),
    )
    .orderBy(asc(schema.integrationOutbox.createdAt))
    .limit(options.limit ?? 25);

  for (const row of due) {
    const claim = await db
      .update(schema.integrationOutbox)
      .set({ lockedUntil: new Date(now.getTime() + CLAIM_MS) })
      .where(
        and(
          eq(schema.integrationOutbox.id, row.id),
          eq(schema.integrationOutbox.status, "PENDING"),
          or(isNull(schema.integrationOutbox.lockedUntil), lte(schema.integrationOutbox.lockedUntil, now)),
        ),
      );
    if (affectedRows(claim) !== 1) continue;

    const rawBody = JSON.stringify(row.payload);
    const timestamp = String(Math.floor(now.getTime() / 1000));
    let statusCode: number | null = null;
    let error: string | null = null;

    try {
      const response = await fetchImpl(settings.webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "CheckIQ-Webhooks/1",
          "X-CheckIQ-Event-Id": row.id,
          "X-CheckIQ-Event-Type": row.eventType,
          "X-CheckIQ-Timestamp": timestamp,
          "X-CheckIQ-Signature": signatureHeader(
            { current: settings.currentSecret, previous: settings.previousSecret },
            timestamp,
            rawBody,
          ),
        },
        body: rawBody,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      statusCode = response.status;
      if (statusCode < 200 || statusCode >= 300) error = `HTTP ${statusCode}`;
    } catch (caught) {
      error = caught instanceof Error ? caught.message.slice(0, 500) : "Delivery failed";
    }

    const attempts = row.attempts + 1;
    if (!error) {
      await db
        .update(schema.integrationOutbox)
        .set({
          status: "DELIVERED",
          attempts,
          deliveredAt: now,
          lastStatusCode: statusCode,
          lastError: null,
          lockedUntil: null,
        })
        .where(eq(schema.integrationOutbox.id, row.id));
      result.delivered += 1;
      continue;
    }

    if (attempts >= MAX_ATTEMPTS) {
      await db
        .update(schema.integrationOutbox)
        .set({ status: "DEAD", attempts, lastStatusCode: statusCode, lastError: error, lockedUntil: null })
        .where(eq(schema.integrationOutbox.id, row.id));
      await recordAudit({
        action: "INTEGRATION_EVENT_DEAD_LETTERED",
        actorRole: "SYSTEM",
        entityType: "integration_event",
        entityId: row.id,
        caseId: row.caseId,
        newValue: { eventType: row.eventType, attempts, lastStatusCode: statusCode },
        reason: error,
      });
      result.deadLettered += 1;
      continue;
    }

    const delay = RETRY_DELAYS_MS[attempts - 1] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]!;
    await db
      .update(schema.integrationOutbox)
      .set({
        attempts,
        nextAttemptAt: new Date(now.getTime() + delay),
        lastStatusCode: statusCode,
        lastError: error,
        lockedUntil: null,
      })
      .where(eq(schema.integrationOutbox.id, row.id));
    result.retried += 1;
  }

  return result;
}

let timer: NodeJS.Timeout | null = null;

/**
 * Starts the in-process delivery worker. CheckIQ runs as one Node process on
 * Hostinger; the interval skips a tick while the previous one is still
 * running, and the row claim keeps a second process from double-sending.
 */
export function startIntegrationWorker(): void {
  if (timer || !isCosmoIntegrationEnabled()) return;
  const logger = getLogger();
  let running = false;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    processDueEvents()
      .then((outcome) => {
        if (outcome.delivered + outcome.retried + outcome.deadLettered > 0) {
          logger.info(outcome, "integration webhook delivery run");
        }
      })
      .catch((error: unknown) => logger.error({ err: error }, "integration webhook delivery failed"))
      .finally(() => {
        running = false;
      });
  }, getConfig().INTEGRATION_WORKER_INTERVAL_SECONDS * 1000);
  timer.unref();
  logger.info("COSMO integration webhook worker started");
}

export function stopIntegrationWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
