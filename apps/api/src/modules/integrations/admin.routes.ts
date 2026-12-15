import {
  createIntegrationClientSchema,
  OUTBOX_STATUSES,
  updateIntegrationSettingsSchema,
  type IntegrationClientView,
  type IntegrationSettingsView,
  type OutboxEventView,
} from "@checkiq/contracts";
import { count, desc, eq } from "drizzle-orm";
import { Router, type Request } from "express";
import { z } from "zod";
import { getDatabase, schema } from "../../db/client.js";
import { conflict, notFound } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { requirePermission, requirePrincipal } from "../../middleware/authenticate.js";
import { validate } from "../../middleware/validate.js";
import { recordAudit } from "../../services/audit.service.js";
import { isCosmoIntegrationEnabled } from "./flag.js";
import { generateIntegrationKey } from "./keys.js";
import { clearPreviousSecret, loadWebhookSettings, rotateSigningSecret, saveWebhookUrl } from "./settings.js";

/**
 * Settings → COSMO integration. Super Administrator only (`role:manage`).
 *
 * Keys and the signing secret are returned exactly once, in the response that
 * creates them; afterwards only a prefix (keys) or a yes/no (secret) is shown.
 */
export const integrationsAdminRouter = Router();

const guard = [requirePrincipal, requirePermission("role:manage")];
const idParam = z.object({ id: z.string().uuid() });

function clientView(row: typeof schema.integrationClients.$inferSelect): IntegrationClientView {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    rotatedAt: row.rotatedAt?.toISOString() ?? null,
  };
}

async function settingsView(): Promise<IntegrationSettingsView> {
  const settings = await loadWebhookSettings();
  return {
    enabled: isCosmoIntegrationEnabled(),
    webhookUrl: settings.webhookUrl,
    hasSigningSecret: Boolean(settings.currentSecret),
    hasPreviousSigningSecret: Boolean(settings.previousSecret),
    secretRotatedAt: settings.secretRotatedAt?.toISOString() ?? null,
  };
}

function auditBase(req: Request) {
  return {
    actorId: req.principal!.userId,
    actorName: req.principal!.fullName,
    actorRole: req.principal!.roles[0] ?? null,
    ipAddress: req.ipAddress ?? null,
    userAgent: req.userAgent ?? null,
    requestId: req.requestId,
  };
}

integrationsAdminRouter.get("/admin/integrations", ...guard, async (_req, res) => {
  const { db } = getDatabase();
  const clients = await db
    .select()
    .from(schema.integrationClients)
    .orderBy(desc(schema.integrationClients.createdAt));
  res.status(200).json({ data: { settings: await settingsView(), clients: clients.map(clientView) } });
});

integrationsAdminRouter.post(
  "/admin/integrations/clients",
  ...guard,
  validate({ body: createIntegrationClientSchema }),
  async (req, res) => {
    const { name } = req.body as { name: string };
    const { key, prefix, hash } = generateIntegrationKey();
    const id = newId();
    const { db } = getDatabase();
    await db.insert(schema.integrationClients).values({
      id,
      name,
      keyPrefix: prefix,
      keyHash: hash,
      createdBy: req.principal!.userId,
    });
    await recordAudit({
      action: "INTEGRATION_CLIENT_CREATED",
      entityType: "integration_client",
      entityId: id,
      newValue: { name, keyPrefix: prefix },
      ...auditBase(req),
    });
    const [row] = await db.select().from(schema.integrationClients).where(eq(schema.integrationClients.id, id)).limit(1);
    res.status(201).json({ data: { client: clientView(row!), key } });
  },
);

integrationsAdminRouter.post(
  "/admin/integrations/clients/:id/rotate",
  ...guard,
  validate({ params: idParam }),
  async (req, res) => {
    const { db } = getDatabase();
    const id = String(req.params.id);
    const [existing] = await db.select().from(schema.integrationClients).where(eq(schema.integrationClients.id, id)).limit(1);
    if (!existing) throw notFound("Integration client not found");
    if (existing.revokedAt) throw conflict("A revoked key cannot be rotated. Create a new client instead.");
    const { key, prefix, hash } = generateIntegrationKey();
    await db
      .update(schema.integrationClients)
      .set({ keyPrefix: prefix, keyHash: hash, rotatedAt: new Date() })
      .where(eq(schema.integrationClients.id, id));
    await recordAudit({
      action: "INTEGRATION_CLIENT_ROTATED",
      entityType: "integration_client",
      entityId: id,
      previousValue: { keyPrefix: existing.keyPrefix },
      newValue: { keyPrefix: prefix },
      ...auditBase(req),
    });
    const [row] = await db.select().from(schema.integrationClients).where(eq(schema.integrationClients.id, id)).limit(1);
    res.status(200).json({ data: { client: clientView(row!), key } });
  },
);

integrationsAdminRouter.post(
  "/admin/integrations/clients/:id/revoke",
  ...guard,
  validate({ params: idParam }),
  async (req, res) => {
    const { db } = getDatabase();
    const id = String(req.params.id);
    const [existing] = await db.select().from(schema.integrationClients).where(eq(schema.integrationClients.id, id)).limit(1);
    if (!existing) throw notFound("Integration client not found");
    if (!existing.revokedAt) {
      await db.update(schema.integrationClients).set({ revokedAt: new Date() }).where(eq(schema.integrationClients.id, id));
      await recordAudit({
        action: "INTEGRATION_CLIENT_REVOKED",
        entityType: "integration_client",
        entityId: id,
        newValue: { keyPrefix: existing.keyPrefix },
        ...auditBase(req),
      });
    }
    const [row] = await db.select().from(schema.integrationClients).where(eq(schema.integrationClients.id, id)).limit(1);
    res.status(200).json({ data: { client: clientView(row!) } });
  },
);

integrationsAdminRouter.put(
  "/admin/integrations/settings",
  ...guard,
  validate({ body: updateIntegrationSettingsSchema }),
  async (req, res) => {
    const { webhookUrl } = req.body as { webhookUrl: string | null };
    const before = await loadWebhookSettings();
    await saveWebhookUrl(webhookUrl, req.principal!.userId);
    await recordAudit({
      action: "INTEGRATION_SETTINGS_CHANGED",
      entityType: "integration_settings",
      entityId: "cosmo",
      previousValue: { webhookUrl: before.webhookUrl },
      newValue: { webhookUrl },
      ...auditBase(req),
    });
    res.status(200).json({ data: await settingsView() });
  },
);

integrationsAdminRouter.post("/admin/integrations/settings/rotate-secret", ...guard, async (req, res) => {
  const secret = await rotateSigningSecret(req.principal!.userId);
  await recordAudit({
    action: "INTEGRATION_SECRET_ROTATED",
    entityType: "integration_settings",
    entityId: "cosmo",
    ...auditBase(req),
  });
  res.status(200).json({ data: { settings: await settingsView(), secret } });
});

integrationsAdminRouter.post("/admin/integrations/settings/clear-previous-secret", ...guard, async (req, res) => {
  await clearPreviousSecret(req.principal!.userId);
  await recordAudit({
    action: "INTEGRATION_SECRET_ROTATED",
    entityType: "integration_settings",
    entityId: "cosmo",
    reason: "Previous signing secret retired",
    ...auditBase(req),
  });
  res.status(200).json({ data: await settingsView() });
});

const eventsQuery = z.object({
  status: z.enum(OUTBOX_STATUSES).default("DEAD"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

integrationsAdminRouter.get(
  "/admin/integrations/events",
  ...guard,
  validate({ query: eventsQuery }),
  async (req, res) => {
    const query = req.query as unknown as z.infer<typeof eventsQuery>;
    const { db } = getDatabase();
    const where = eq(schema.integrationOutbox.status, query.status);
    const [total] = await db.select({ value: count() }).from(schema.integrationOutbox).where(where);
    const rows = await db
      .select({ event: schema.integrationOutbox, caseNumber: schema.bgvCases.caseNumber })
      .from(schema.integrationOutbox)
      .leftJoin(schema.bgvCases, eq(schema.bgvCases.id, schema.integrationOutbox.caseId))
      .where(where)
      .orderBy(desc(schema.integrationOutbox.createdAt))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const data: OutboxEventView[] = rows.map(({ event, caseNumber }) => ({
      id: event.id,
      caseNumber,
      eventType: event.eventType,
      status: event.status as OutboxEventView["status"],
      attempts: event.attempts,
      nextAttemptAt: event.status === "PENDING" ? event.nextAttemptAt.toISOString() : null,
      lastError: event.lastError,
      lastStatusCode: event.lastStatusCode,
      deliveredAt: event.deliveredAt?.toISOString() ?? null,
      createdAt: event.createdAt.toISOString(),
    }));
    const totalCount = Number(total?.value ?? 0);
    res.status(200).json({
      data,
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total: totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / query.pageSize)),
      },
    });
  },
);

integrationsAdminRouter.post(
  "/admin/integrations/events/:id/resend",
  ...guard,
  validate({ params: idParam }),
  async (req, res) => {
    const { db } = getDatabase();
    const id = String(req.params.id);
    const [event] = await db.select().from(schema.integrationOutbox).where(eq(schema.integrationOutbox.id, id)).limit(1);
    if (!event) throw notFound("Event not found");
    if (event.status === "DELIVERED") throw conflict("This event has already been delivered.");
    await db
      .update(schema.integrationOutbox)
      .set({ status: "PENDING", attempts: 0, nextAttemptAt: new Date(), lockedUntil: null })
      .where(eq(schema.integrationOutbox.id, id));
    await recordAudit({
      action: "INTEGRATION_EVENT_RESENT",
      entityType: "integration_event",
      entityId: id,
      caseId: event.caseId,
      previousValue: { status: event.status, attempts: event.attempts },
      ...auditBase(req),
    });
    res.status(200).json({ data: { id, status: "PENDING" } });
  },
);
