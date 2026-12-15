import { z } from "zod";
import { passwordSchema } from "./auth.js";

/**
 * COSMO HR integration contracts (`/api/integrations/v1/*`).
 *
 * Field names are snake_case on purpose: this is an external, machine-to-machine
 * contract, documented in `docs/11-cosmo-integration.md`, and COSMO's receiver
 * is built from that document.
 */

/** Webhook event types CheckIQ sends to COSMO. */
export const INTEGRATION_EVENT_TYPES = [
  "case.created",
  "case.status_changed",
  "case.score_generated",
  "case.decision",
  "case.closed",
] as const;
export type IntegrationEventType = (typeof INTEGRATION_EVENT_TYPES)[number];

/** Where a case was started. */
export const INTEGRATION_CASE_SOURCES = ["cosmo", "checkiq"] as const;
export type IntegrationCaseSource = (typeof INTEGRATION_CASE_SOURCES)[number];

/** Why COSMO closes a case. */
export const INTEGRATION_CLOSE_REASONS = ["candidate_rejected", "candidate_withdrawn"] as const;
export type IntegrationCloseReason = (typeof INTEGRATION_CLOSE_REASONS)[number];

/** Outbox delivery states. */
export const OUTBOX_STATUSES = ["PENDING", "DELIVERED", "DEAD"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** COSMO's application id. Opaque to CheckIQ; unique per case. */
export const externalRefSchema = z
  .string()
  .trim()
  .min(1, { error: "external_ref is required" })
  .max(128)
  .regex(/^[A-Za-z0-9._:\/-]+$/, {
    error: "external_ref may contain letters, numbers and . _ : / - only",
  });

export const integrationCreateCaseSchema = z
  .object({
    external_ref: externalRefSchema,
    candidate: z
      .object({
        full_name: z.string().trim().min(2).max(160),
        email: z.email().max(254),
        mobile: z
          .string()
          .trim()
          .regex(/^\+?[0-9][0-9\s-]{6,19}$/, { error: "Enter a valid mobile number" }),
      })
      .strict(),
    company: z.string().trim().min(1).max(160),
    department: z.string().trim().max(160).optional().nullable(),
    position: z.string().trim().max(160).optional().nullable(),
    package_id: z.string().uuid().optional().nullable(),
  })
  .strict();
export type IntegrationCreateCaseRequest = z.infer<typeof integrationCreateCaseSchema>;

export const integrationCaseListQuerySchema = z
  .object({
    updated_since: z.iso.datetime({ offset: true }).optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export type IntegrationCaseListQuery = z.infer<typeof integrationCaseListQuerySchema>;

/** A CheckIQ Case ID (the case number), e.g. `BGV-2026-000123`. */
export const integrationCaseIdSchema = z
  .string()
  .regex(/^[A-Z]{2,8}-\d{4}-\d{4,10}$/, { error: "Not a CheckIQ Case ID" });

export const integrationCloseCaseSchema = z
  .object({
    reason: z.enum(INTEGRATION_CLOSE_REASONS),
    note: z.string().trim().max(1000).optional().nullable(),
  })
  .strict();
export type IntegrationCloseCaseRequest = z.infer<typeof integrationCloseCaseSchema>;

export interface IntegrationCriticalFlag {
  check: string;
  label: string;
  status: string;
}

/** The case summary returned by the API and carried by every event. */
export interface IntegrationCaseSummary {
  case_id: string;
  candidate_id: string;
  external_ref: string | null;
  source: IntegrationCaseSource;
  status: string;
  version: number;
  score: number | null;
  threshold: number | null;
  decision: "APPROVED" | "BELOW_THRESHOLD" | null;
  critical_flags: IntegrationCriticalFlag[];
  candidate: { full_name: string; email: string; mobile: string };
  company: string | null;
  department: string | null;
  position: string | null;
  closed_reason: IntegrationCloseReason | null;
  created_at: string;
  updated_at: string;
}

export interface IntegrationEvent extends IntegrationCaseSummary {
  event_id: string;
  event_type: IntegrationEventType;
  occurred_at: string;
}

// ---------------------------------------------------------------------------
// Administration (Super Administrator, CheckIQ Settings)
// ---------------------------------------------------------------------------

export const createIntegrationClientSchema = z
  .object({ name: z.string().trim().min(2).max(120) })
  .strict();

export const updateIntegrationSettingsSchema = z
  .object({
    webhookUrl: z
      .union([z.url({ protocol: /^https?$/ }).max(500), z.literal("")])
      .transform((value) => (value === "" ? null : value)),
  })
  .strict();

export interface IntegrationClientView {
  id: string;
  name: string;
  keyPrefix: string;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  rotatedAt: string | null;
}

export interface IntegrationSettingsView {
  enabled: boolean;
  webhookUrl: string | null;
  hasSigningSecret: boolean;
  hasPreviousSigningSecret: boolean;
  secretRotatedAt: string | null;
}

export interface OutboxEventView {
  id: string;
  caseNumber: string | null;
  eventType: string;
  status: OutboxStatus;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  lastStatusCode: number | null;
  deliveredAt: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Candidate invitation (set-password link)
// ---------------------------------------------------------------------------

export const acceptInviteSchema = z
  .object({
    token: z.string().min(20).max(200),
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .strict();
export type AcceptInviteRequest = z.infer<typeof acceptInviteSchema>;
