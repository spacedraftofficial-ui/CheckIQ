import { and, eq, isNull } from "drizzle-orm";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import rateLimit from "express-rate-limit";
import { getConfig } from "../../config.js";
import { getDatabase, schema } from "../../db/client.js";
import { randomToken, sha256 } from "../../lib/crypto.js";
import { notFound, unauthenticated } from "../../lib/errors.js";
import { getLogger } from "../../lib/logger.js";
import { recordAudit } from "../../services/audit.service.js";
import { isCosmoIntegrationEnabled } from "./flag.js";

/**
 * Service keys for COSMO.
 *
 * A key is `ciqk_` followed by 43 random base64url characters (256 bits). Only
 * its SHA-256 is stored: a high-entropy key does not need a slow hash, and the
 * hash lets the key be found with one indexed lookup. The plain key is shown
 * to the Super Administrator once, when it is created or rotated.
 *
 * Keys are not user JWTs: they are accepted only on `/api/integrations/v1/*`,
 * and a user's access token is not accepted there.
 */

export const KEY_PREFIX = "ciqk_";

export function generateIntegrationKey(): { key: string; prefix: string; hash: string } {
  const key = `${KEY_PREFIX}${randomToken(32)}`;
  return { key, prefix: key.slice(0, 12), hash: sha256(key) };
}

/** 404 for every integration route while the integration is switched off. */
export const requireIntegrationEnabled: RequestHandler = (_req, _res, next) => {
  if (!isCosmoIntegrationEnabled()) {
    next(notFound());
    return;
  }
  next();
};

async function auditFailure(req: Request, reason: string): Promise<void> {
  try {
    await recordAudit({
      action: "INTEGRATION_AUTH_FAILED",
      actorRole: "INTEGRATION",
      entityType: "integration_client",
      reason,
      newValue: { method: req.method, path: req.path },
      ipAddress: req.ipAddress ?? null,
      userAgent: req.userAgent ?? null,
      requestId: req.requestId,
    });
  } catch (error) {
    getLogger().error({ err: error }, "failed to audit integration auth failure");
  }
}

/**
 * Authenticates `Authorization: Bearer <key>`. Missing, unknown and revoked
 * keys all answer the same 401, so the response does not say which it was;
 * the audit trail does.
 */
export async function integrationAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.header("authorization");
    if (!header?.startsWith("Bearer ")) {
      await auditFailure(req, "missing key");
      throw unauthenticated("A valid integration key is required");
    }
    const key = header.slice("Bearer ".length).trim();
    if (!key.startsWith(KEY_PREFIX) || key.length > 200) {
      await auditFailure(req, "malformed key");
      throw unauthenticated("A valid integration key is required");
    }

    const { db } = getDatabase();
    const [client] = await db
      .select()
      .from(schema.integrationClients)
      .where(eq(schema.integrationClients.keyHash, sha256(key)))
      .limit(1);

    if (!client) {
      await auditFailure(req, "unknown key");
      throw unauthenticated("A valid integration key is required");
    }
    if (client.revokedAt) {
      await auditFailure(req, `revoked key for client ${client.id}`);
      throw unauthenticated("A valid integration key is required");
    }

    req.integrationClient = { id: client.id, name: client.name };
    await db
      .update(schema.integrationClients)
      .set({ lastUsedAt: new Date() })
      .where(and(eq(schema.integrationClients.id, client.id), isNull(schema.integrationClients.revokedAt)));
    next();
  } catch (error) {
    next(error);
  }
}

/** Records every authenticated call once the response is sent. */
export const auditIntegrationCall: RequestHandler = (req, res, next) => {
  res.on("finish", () => {
    const client = req.integrationClient;
    if (!client) return;
    recordAudit({
      action: "INTEGRATION_API_CALL",
      actorName: client.name,
      actorRole: "INTEGRATION",
      entityType: "integration_client",
      entityId: client.id,
      newValue: { method: req.method, path: req.path, status: res.statusCode },
      ipAddress: req.ipAddress ?? null,
      userAgent: req.userAgent ?? null,
      requestId: req.requestId,
    }).catch((error: unknown) => {
      getLogger().error({ err: error }, "failed to audit integration call");
    });
  });
  next();
};

/** Per-client rate limit (`INTEGRATION_RATE_LIMIT_PER_MINUTE`). */
export const integrationRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: getConfig().INTEGRATION_RATE_LIMIT_PER_MINUTE,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => `integration:${req.integrationClient?.id ?? "anonymous"}`,
  handler: (req, res) => {
    res.status(429).json({
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests for this integration key. Slow down and retry.",
        requestId: req.requestId,
      },
    });
  },
});
