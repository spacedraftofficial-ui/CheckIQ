import {
  index,
  int,
  json,
  mysqlTable,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import { users } from "./identity.js";
import { bgvCases } from "./case.js";

/**
 * COSMO HR integration (docs/11-cosmo-integration.md).
 *
 * Every table here is new and only written while `COSMO_INTEGRATION_ENABLED`
 * is on, so the existing candidate and HR flows never depend on it.
 */

/** Service clients (COSMO). The key itself is never stored, only its SHA-256. */
export const integrationClients = mysqlTable(
  "integration_clients",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    name: varchar("name", { length: 120 }).notNull(),
    /** First characters of the key, shown in Settings so a key can be recognised. */
    keyPrefix: varchar("key_prefix", { length: 16 }).notNull(),
    keyHash: varchar("key_hash", { length: 64 }).notNull(),
    createdBy: varchar("created_by", { length: 36 }).references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { mode: "date", fsp: 3 }).notNull().defaultNow(),
    rotatedAt: timestamp("rotated_at", { mode: "date", fsp: 3 }),
    revokedAt: timestamp("revoked_at", { mode: "date", fsp: 3 }),
    lastUsedAt: timestamp("last_used_at", { mode: "date", fsp: 3 }),
  },
  (t) => [uniqueIndex("uq_integration_clients_key_hash").on(t.keyHash)],
);

/** One row per integration (`id = 'cosmo'`). Secrets are encrypted at rest. */
export const integrationSettings = mysqlTable("integration_settings", {
  id: varchar("id", { length: 32 }).primaryKey(),
  webhookUrl: varchar("webhook_url", { length: 500 }),
  secretCurrentEncrypted: varchar("secret_current_encrypted", { length: 512 }),
  secretPreviousEncrypted: varchar("secret_previous_encrypted", { length: 512 }),
  secretRotatedAt: timestamp("secret_rotated_at", { mode: "date", fsp: 3 }),
  updatedBy: varchar("updated_by", { length: 36 }).references(() => users.id, {
    onDelete: "set null",
  }),
  updatedAt: timestamp("updated_at", { mode: "date", fsp: 3 }).notNull().defaultNow(),
});

/**
 * Links a CheckIQ case to COSMO. `external_ref` is COSMO's application id and
 * is unique, which makes `POST /cases` idempotent. `sync_version` is the
 * monotonic `version` carried by events.
 */
export const integrationCaseLinks = mysqlTable(
  "integration_case_links",
  {
    caseId: varchar("case_id", { length: 36 })
      .primaryKey()
      .references(() => bgvCases.id, { onDelete: "cascade" }),
    externalRef: varchar("external_ref", { length: 128 }),
    source: varchar("source", { length: 16 }).notNull(),
    syncVersion: int("sync_version").notNull().default(0),
    closedReason: varchar("closed_reason", { length: 32 }),
    closedNote: varchar("closed_note", { length: 1000 }),
    createdAt: timestamp("created_at", { mode: "date", fsp: 3 }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date", fsp: 3 }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_integration_case_links_ref").on(t.externalRef),
    index("ix_integration_case_links_updated").on(t.updatedAt, t.caseId),
  ],
);

/** Transactional outbox of webhook events. Written in the business transaction. */
export const integrationOutbox = mysqlTable(
  "integration_outbox",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    caseId: varchar("case_id", { length: 36 }).references(() => bgvCases.id, {
      onDelete: "set null",
    }),
    eventType: varchar("event_type", { length: 40 }).notNull(),
    payload: json("payload").$type<Record<string, unknown>>().notNull(),
    status: varchar("status", { length: 16 }).notNull().default("PENDING"),
    attempts: int("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { mode: "date", fsp: 3 }).notNull().defaultNow(),
    lockedUntil: timestamp("locked_until", { mode: "date", fsp: 3 }),
    lastError: varchar("last_error", { length: 1000 }),
    lastStatusCode: int("last_status_code"),
    deliveredAt: timestamp("delivered_at", { mode: "date", fsp: 3 }),
    createdAt: timestamp("created_at", { mode: "date", fsp: 3 }).notNull().defaultNow(),
  },
  (t) => [
    index("ix_integration_outbox_due").on(t.status, t.nextAttemptAt),
    index("ix_integration_outbox_case").on(t.caseId),
  ],
);

/** One-time set-password links for candidates invited through COSMO. */
export const candidateInvites = mysqlTable(
  "candidate_invites",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    userId: varchar("user_id", { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    caseId: varchar("case_id", { length: 36 }).references(() => bgvCases.id, {
      onDelete: "set null",
    }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    expiresAt: timestamp("expires_at", { mode: "date", fsp: 3 }).notNull(),
    usedAt: timestamp("used_at", { mode: "date", fsp: 3 }),
    createdAt: timestamp("created_at", { mode: "date", fsp: 3 }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_candidate_invites_token").on(t.tokenHash),
    index("ix_candidate_invites_user").on(t.userId),
  ],
);
