import type { Document } from "@checkiq/contracts";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDatabase, schema } from "../../db/client.js";
import { newId } from "../../lib/ids.js";
import { recordAudit } from "../../services/audit.service.js";
import { asExperienceLevel, requirementIsRequired } from "../../services/requirement-rules.js";
import { requirementAppliesTo } from "@checkiq/contracts";

/**
 * Document read models.
 *
 * Documents are read through a service so that the same masking and access
 * rules apply to the candidate view and the staff view.
 */

/**
 * Lists a case's documents. For the candidate (`forCandidate`), documents that
 * do not apply to them (e.g. payslips for a fresher, retired requirements) are
 * left out unless they already uploaded something there. Staff see everything,
 * with `applicable` telling them what the candidate was asked for.
 */
export async function listCaseDocuments(caseId: string, options: { forCandidate?: boolean } = {}): Promise<Document[]> {
  const { db } = getDatabase();
  const [owner] = await db
    .select({ experienceLevel: schema.candidateProfiles.experienceLevel })
    .from(schema.bgvCases)
    .innerJoin(schema.candidateProfiles, eq(schema.candidateProfiles.id, schema.bgvCases.profileId))
    .where(eq(schema.bgvCases.id, caseId))
    .limit(1);
  const level = asExperienceLevel(owner?.experienceLevel);
  const rows = await db
    .select({
      id: schema.documents.id,
      requirementId: schema.documents.requirementId,
      caseId: schema.documents.caseId,
      documentTypeId: schema.documents.documentTypeId,
      label: schema.documents.label,
      status: schema.documents.status,
      currentVersionId: schema.documents.currentVersionId,
      assignedVerifierId: schema.documents.assignedVerifierId,
      verifiedAt: schema.documents.verifiedAt,
      reviewerRemarks: schema.documents.reviewerRemarks,
      evidenceReference: schema.documents.evidenceReference,
      versionCount: schema.documents.versionCount,

      isMandatory: schema.documentRequirements.isMandatory,
      appliesTo: schema.documentRequirements.appliesTo,
      allowNotAvailable: schema.documentRequirements.allowNotAvailable,
      displayOrder: schema.documentRequirements.displayOrder,
      notAvailableReason: schema.documents.notAvailableReason,
      createdAt: schema.documents.createdAt,
      updatedAt: schema.documents.updatedAt,
      categoryCode: schema.documentCategories.code,
      documentTypeCode: schema.documentTypes.code,
      verifierName: schema.users.fullName,
    })
    .from(schema.documents)
    .innerJoin(
      schema.documentTypes,
      eq(schema.documentTypes.id, schema.documents.documentTypeId),
    )
    .innerJoin(
      schema.documentCategories,
      eq(schema.documentCategories.id, schema.documentTypes.categoryId),
    )
    .innerJoin(
      schema.documentRequirements,
      eq(schema.documentRequirements.id, schema.documents.requirementId),
    )
    .leftJoin(schema.users, eq(schema.users.id, schema.documents.assignedVerifierId))
    .where(eq(schema.documents.caseId, caseId))
    .orderBy(schema.documentRequirements.displayOrder, schema.documents.createdAt);

  const visible = options.forCandidate
    ? rows.filter(
        (row) =>
          requirementAppliesTo(row.appliesTo, level) || Boolean(row.currentVersionId) || row.status === "NOT_AVAILABLE",
      )
    : rows;

  const documentIds = visible.map((row) => row.id);
  const versions = documentIds.length
    ? await db
        .select()
        .from(schema.documentVersions)
        .where(
          and(
            eq(schema.documentVersions.isCurrent, true),
            inArray(schema.documentVersions.documentId, documentIds),
          ),
        )
    : [];

  return visible.map((row) => {
    const current = versions.find((version) => version.documentId === row.id) ?? null;
    return {
      id: row.id,
      requirementId: row.requirementId,
      caseId: row.caseId,
      categoryCode: row.categoryCode as Document["categoryCode"],
      documentTypeCode: row.documentTypeCode,
      label: row.label,
      status: row.status as Document["status"],
      isMandatory: row.isMandatory,
      appliesTo: row.appliesTo as Document["appliesTo"],
      requiredForCandidate: requirementIsRequired(row, level),
      applicable: requirementAppliesTo(row.appliesTo, level),
      allowNotAvailable: row.allowNotAvailable,
      notAvailableReason: row.notAvailableReason,
      currentVersion: current
        ? {
            id: current.id,
            versionNumber: current.versionNumber,
            originalFilename: current.originalFilename,
            mimeType: current.mimeType,
            sizeBytes: current.sizeBytes,
            checksumSha256: current.checksumSha256,
            uploadedAt: current.uploadedAt.toISOString(),
            uploadedBy: current.uploadedBy,
            isCurrent: current.isCurrent,
            malwareScanStatus: current.malwareScanStatus as NonNullable<Document["currentVersion"]>["malwareScanStatus"],
          }
        : null,
      versionCount: row.versionCount,
      assignedVerifierId: row.assignedVerifierId,
      assignedVerifierName: row.verifierName,
      verifiedAt: row.verifiedAt?.toISOString() ?? null,
      reviewerRemarks: row.reviewerRemarks,
      evidenceReference: row.evidenceReference,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export async function listDocumentVersions(documentId: string) {
  const { db } = getDatabase();
  const rows = await db
    .select({
      id: schema.documentVersions.id,
      versionNumber: schema.documentVersions.versionNumber,
      originalFilename: schema.documentVersions.originalFilename,
      mimeType: schema.documentVersions.mimeType,
      sizeBytes: schema.documentVersions.sizeBytes,
      checksumSha256: schema.documentVersions.checksumSha256,
      uploadedAt: schema.documentVersions.uploadedAt,
      uploadedBy: schema.documentVersions.uploadedBy,
      isCurrent: schema.documentVersions.isCurrent,
      malwareScanStatus: schema.documentVersions.malwareScanStatus,
      uploaderName: schema.users.fullName,
    })
    .from(schema.documentVersions)
    .leftJoin(schema.users, eq(schema.users.id, schema.documentVersions.uploadedBy))
    .where(eq(schema.documentVersions.documentId, documentId))
    .orderBy(desc(schema.documentVersions.versionNumber));

  return rows.map((row) => ({
    id: row.id,
    versionNumber: row.versionNumber,
    originalFilename: row.originalFilename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    checksumSha256: row.checksumSha256,
    uploadedAt: row.uploadedAt.toISOString(),
    uploadedBy: row.uploadedBy,
    isCurrent: row.isCurrent,
    malwareScanStatus: row.malwareScanStatus,
    uploaderName: row.uploaderName,
  }));
}

export { recordAudit, newId };
