import { requirementAppliesTo, type ExperienceLevel } from "@checkiq/contracts";

/**
 * The rules that decide which documents a candidate has to provide and when a
 * document counts as done. Readiness, progress percentages and the case list
 * all use these, so they can never disagree.
 */

/** Statuses that mean "this still needs something from the candidate". */
export const DOCUMENT_GAP_STATUSES = ["MISSING", "REJECTED", "CLARIFICATION_REQUIRED"] as const;

/** A document counts as done when it has a usable upload, or the candidate said they do not have it. */
export function documentIsSatisfied(document: { status: string; currentVersionId: string | null }): boolean {
  if (document.status === "NOT_AVAILABLE") return true;
  return Boolean(document.currentVersionId) && !(DOCUMENT_GAP_STATUSES as readonly string[]).includes(document.status);
}

export function asExperienceLevel(value: string | null | undefined): ExperienceLevel | null {
  return value === "FRESHER" || value === "EXPERIENCED" ? value : null;
}

/** Whether the candidate has to provide this requirement. */
export function requirementIsRequired(
  requirement: { isMandatory: boolean; appliesTo: string },
  level: ExperienceLevel | null,
): boolean {
  return requirement.isMandatory && requirementAppliesTo(requirement.appliesTo, level);
}

/** Profile fields that only someone who has worked before can fill in. */
export const EXPERIENCE_ONLY_PROFILE_FIELDS = ["employment"] as const;

/** Pseudo profile field: the candidate has not said whether they are a fresher or experienced. */
export const EXPERIENCE_LEVEL_FIELD = "experienceLevel";
