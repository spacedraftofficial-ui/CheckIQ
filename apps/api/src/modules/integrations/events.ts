import type {
  IntegrationCaseSource,
  IntegrationCaseSummary,
  IntegrationCloseReason,
  IntegrationEvent,
  IntegrationEventType,
} from "@checkiq/contracts";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { schema } from "../../db/client.js";
import type { Db, Tx } from "../../db/types.js";
import { newId } from "../../lib/ids.js";
import { isCosmoIntegrationEnabled } from "./flag.js";

type Executor = Db | Tx;

/** Check statuses reported to COSMO as critical flags. */
export const CRITICAL_CHECK_STATUSES = ["DISCREPANCY_FOUND", "REJECTED"] as const;

const DECISION_STATUSES = [
  "BGV_APPROVED",
  "ELIGIBLE_FOR_FINAL_INTERVIEW",
  "BELOW_BGV_ELIGIBILITY_THRESHOLD",
  // A return for more work clears an earlier decision.
  "VERIFICATION_IN_PROGRESS",
];

function decisionFor(status: string | null | undefined): IntegrationCaseSummary["decision"] {
  if (status === "BGV_APPROVED" || status === "ELIGIBLE_FOR_FINAL_INTERVIEW") return "APPROVED";
  if (status === "BELOW_BGV_ELIGIBILITY_THRESHOLD") return "BELOW_THRESHOLD";
  return null;
}

/** The event type a status transition produces: exactly one event per transition. */
export function eventTypeForTransition(to: string): IntegrationEventType {
  if (to === "CLOSED") return "case.closed";
  if (decisionFor(to) !== null) return "case.decision";
  return "case.status_changed";
}

/** Creates the link row for a case if it does not exist yet. */
export async function ensureCaseLink(
  executor: Executor,
  caseId: string,
  source: IntegrationCaseSource = "checkiq",
  externalRef: string | null = null,
): Promise<void> {
  const [existing] = await executor
    .select({ caseId: schema.integrationCaseLinks.caseId })
    .from(schema.integrationCaseLinks)
    .where(eq(schema.integrationCaseLinks.caseId, caseId))
    .limit(1);
  if (existing) return;
  const now = new Date();
  await executor.insert(schema.integrationCaseLinks).values({
    caseId,
    externalRef,
    source,
    syncVersion: 0,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * Builds the case summary COSMO sees: the API response and the body of every
 * event. Returns null when the case does not exist.
 */
export async function buildCaseSummary(
  executor: Executor,
  caseId: string,
): Promise<IntegrationCaseSummary | null> {
  const [row] = await executor
    .select({
      caseRow: schema.bgvCases,
      profile: {
        candidateId: schema.candidateProfiles.candidateId,
        fullName: schema.candidateProfiles.fullName,
        email: schema.candidateProfiles.email,
        mobile: schema.candidateProfiles.mobile,
      },
      link: schema.integrationCaseLinks,
    })
    .from(schema.bgvCases)
    .innerJoin(schema.candidateProfiles, eq(schema.candidateProfiles.id, schema.bgvCases.profileId))
    .leftJoin(schema.integrationCaseLinks, eq(schema.integrationCaseLinks.caseId, schema.bgvCases.id))
    .where(eq(schema.bgvCases.id, caseId))
    .limit(1);
  if (!row) return null;
  const { caseRow, profile, link } = row;

  const [score] = await executor
    .select({ totalScore: schema.bgvScores.totalScore, threshold: schema.bgvScores.threshold })
    .from(schema.bgvScores)
    .where(eq(schema.bgvScores.caseId, caseId))
    .orderBy(desc(schema.bgvScores.generatedAt))
    .limit(1);

  const flags = await executor
    .select({
      check: schema.verificationChecks.checkTypeCode,
      label: schema.verificationChecks.label,
      status: schema.verificationChecks.status,
    })
    .from(schema.verificationChecks)
    .where(
      and(
        eq(schema.verificationChecks.caseId, caseId),
        inArray(schema.verificationChecks.status, [...CRITICAL_CHECK_STATUSES]),
      ),
    );

  let decision = decisionFor(caseRow.status);
  if (decision === null && caseRow.status === "CLOSED") {
    // A closed case keeps the last decision it reached, if any.
    const [last] = await executor
      .select({ toStatus: schema.caseStatusHistory.toStatus })
      .from(schema.caseStatusHistory)
      .where(
        and(
          eq(schema.caseStatusHistory.caseId, caseId),
          inArray(schema.caseStatusHistory.toStatus, DECISION_STATUSES),
        ),
      )
      .orderBy(desc(schema.caseStatusHistory.createdAt))
      .limit(1);
    decision = decisionFor(last?.toStatus);
  }

  const updatedAt =
    link && link.updatedAt.getTime() > caseRow.updatedAt.getTime() ? link.updatedAt : caseRow.updatedAt;

  return {
    case_id: caseRow.caseNumber,
    candidate_id: profile.candidateId,
    external_ref: link?.externalRef ?? null,
    source: (link?.source as IntegrationCaseSource | undefined) ?? "checkiq",
    status: caseRow.status,
    version: link?.syncVersion ?? 0,
    score: score ? Number(score.totalScore) : null,
    threshold: score ? Number(score.threshold) : null,
    decision,
    critical_flags: flags.map((flag) => ({
      check: flag.check,
      label: flag.label,
      status: flag.status,
    })),
    candidate: { full_name: profile.fullName, email: profile.email, mobile: profile.mobile },
    company: caseRow.company,
    department: caseRow.department,
    position: caseRow.position,
    closed_reason: (link?.closedReason as IntegrationCloseReason | null | undefined) ?? null,
    created_at: caseRow.createdAt.toISOString(),
    updated_at: updatedAt.toISOString(),
  };
}

export interface EmitOptions {
  /** Used only when the link row is created by this call. */
  source?: IntegrationCaseSource;
  externalRef?: string | null;
}

/**
 * Writes an event to the transactional outbox, in the caller's transaction.
 *
 * The case's `sync_version` is incremented first, so every event carries a
 * strictly increasing `version`. Does nothing while the integration is off.
 */
export async function emitCaseEvent(
  tx: Tx,
  caseId: string,
  eventType: IntegrationEventType,
  options: EmitOptions = {},
): Promise<void> {
  if (!isCosmoIntegrationEnabled()) return;

  await ensureCaseLink(tx, caseId, options.source ?? "checkiq", options.externalRef ?? null);
  const now = new Date();
  await tx
    .update(schema.integrationCaseLinks)
    .set({ syncVersion: sql`${schema.integrationCaseLinks.syncVersion} + 1`, updatedAt: now })
    .where(eq(schema.integrationCaseLinks.caseId, caseId));

  const summary = await buildCaseSummary(tx, caseId);
  if (!summary) return;

  const eventId = newId();
  const event: IntegrationEvent = {
    event_id: eventId,
    event_type: eventType,
    occurred_at: now.toISOString(),
    ...summary,
  };

  await tx.insert(schema.integrationOutbox).values({
    id: eventId,
    caseId,
    eventType,
    payload: event as unknown as Record<string, unknown>,
    status: "PENDING",
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
  });
}
