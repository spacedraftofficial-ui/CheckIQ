import { Router } from "express";
import multer from "multer";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDatabase, schema } from "../../db/client.js";
import { param } from "../../lib/request.js";
import { requirePermission, requirePrincipal } from "../../middleware/authenticate.js";
import { uploadRateLimit } from "../../middleware/rate-limit.js";
import { validate } from "../../middleware/validate.js";
import { conflict, forbidden, notFound, uploadRejected, validationError } from "../../lib/errors.js";
import { markDocumentNotAvailableSchema } from "@checkiq/contracts";
import { newId } from "../../lib/ids.js";
import { loadUploadRules, validateUpload } from "../../lib/file-validation.js";
import { createScanner } from "../../lib/scanner.js";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { Request, Response } from "express";
import { resolveStoragePath, storeUploadedFile, temporaryDirectory } from "../../lib/storage.js";
import { recordAudit } from "../../services/audit.service.js";
import { queueNotification } from "../../services/notification.service.js";
import { resolveCase } from "../../services/access.service.js";
import { listCaseDocuments, listDocumentVersions } from "./documents.service.js";

export const documentsRouter = Router();

const upload = multer({
  dest: temporaryDirectory(),
  limits: {
    fileSize: 3 * 1024 * 1024,
    files: 10,
  },
});

const caseParams = z.object({ caseId: z.string().uuid() });
const requirementParams = z.object({
  caseId: z.string().uuid(),
  requirementId: z.string().uuid(),
});
const documentParams = z.object({ documentId: z.string().uuid() });
const versionParams = z.object({
  documentId: z.string().uuid(),
  versionId: z.string().uuid(),
});

/**
 * GET /api/cases/:caseId/documents
 *
 * Lists the documents of a case. A candidate sees their own case; staff must
 * have access to the case.
 */
documentsRouter.get(
  "/cases/:caseId/documents",
  requirePrincipal,
  validate({ params: caseParams }),
  async (req, res) => {
    const { caseRow } = await resolveCase(req.principal!, param(req, "caseId"));
    const forCandidate = req.principal!.candidateProfileId === caseRow.profileId;
    const documents = await listCaseDocuments(caseRow.id, { forCandidate });
    res.status(200).json({ data: documents });
  },
);

/**
 * POST /api/cases/:caseId/documents/:requirementId/upload
 *
 * Uploads a document against a package requirement. Re-uploading creates a new
 * version and supersedes — never overwrites — the previous one.
 */
documentsRouter.post(
  "/cases/:caseId/documents/:requirementId/upload",
  requirePrincipal,
  uploadRateLimit,
  upload.single("file"),
  validate({ params: requirementParams }),
  async (req, res) => {
    const { caseRow, profile } = await resolveCase(req.principal!, param(req, "caseId"));
    const principalCandidateId = req.principal!.candidateId ?? null;
    const file = req.file;
    if (!file) throw uploadRejected("No file was uploaded");

    const rules = await loadUploadRules();
    let validated;
    try {
      validated = await validateUpload(
        file.path,
        file.originalname,
        file.mimetype,
        file.size,
        rules,
      );
    } catch (error) {
      // Never leave an unvalidated file behind.
      const { rm } = await import("node:fs/promises");
      await rm(file.path, { force: true });
      throw error;
    }

    const scanner = createScanner();
    const scan = await scanner.scan(file.path);

    const stored = await storeUploadedFile(file.path, validated.mimeType);

    const { db } = getDatabase();
    const [requirement] = await db
      .select({
        id: schema.documentRequirements.id,
        documentTypeId: schema.documentRequirements.documentTypeId,
        label: schema.documentRequirements.label,
        isMandatory: schema.documentRequirements.isMandatory,
        maxVersions: schema.documentRequirements.maxVersions,
      })
      .from(schema.documentRequirements)
      .where(
        and(
          eq(schema.documentRequirements.id, param(req, "requirementId")),
          eq(schema.documentRequirements.packageId, caseRow.packageId),
        ),
      )
      .limit(1);
    if (!requirement) {
      throw notFound("That document is not required by this background verification package");
    }

    const [existingDocument] = await db
      .select()
      .from(schema.documents)
      .where(
        and(
          eq(schema.documents.caseId, caseRow.id),
          eq(schema.documents.requirementId, requirement.id),
        ),
      )
      .limit(1);

    const isReplacement = Boolean(existingDocument?.currentVersionId);
    const documentId = existingDocument?.id ?? newId();
    const versionNumber = (existingDocument?.versionCount ?? 0) + 1;
    const versionId = newId();

    await db.transaction(async (tx) => {
      if (existingDocument) {
        await tx
          .update(schema.documentVersions)
          .set({ isCurrent: false, supersededAt: new Date() })
          .where(
            and(
              eq(schema.documentVersions.documentId, documentId),
              eq(schema.documentVersions.isCurrent, true),
            ),
          );
      }

      await tx.insert(schema.documentVersions).values({
        id: versionId,
        documentId,
        versionNumber,
        storageKey: stored.storageKey,
        originalFilename: file.originalname.slice(0, 255),
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        checksumSha256: stored.checksumSha256,
        malwareScanStatus: scan.status,
        malwareScanDetail: scan.detail?.slice(0, 500) ?? null,
        uploadedBy: req.principal!.userId,
        isCurrent: true,
      });

      await tx
        .update(schema.documents)
        .set({
          currentVersionId: versionId,
          status: "UPLOADED",
          versionCount: versionNumber,
          verifiedAt: null,
          reviewerRemarks: null,
          // An upload replaces an earlier "I do not have this document".
          notAvailableReason: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.documents.id, documentId));

      await recordAudit(
        {
          action: isReplacement ? "DOCUMENT_REPLACED" : "DOCUMENT_UPLOADED",
          actorId: req.principal!.userId,
          actorName: req.principal!.fullName,
          actorRole: req.principal!.roles[0] ?? null,
          entityType: "document_version",
          entityId: versionId,
          caseId: caseRow.id,
          candidateId: principalCandidateId,
          newValue: {
            documentId,
            requirementId: requirement.id,
            versionNumber,
            originalFilename: file.originalname.slice(0, 255),
            mimeType: stored.mimeType,
            sizeBytes: stored.sizeBytes,
            malwareScanStatus: scan.status,
          },
          ipAddress: req.ipAddress ?? null,
          userAgent: req.userAgent ?? null,
          requestId: req.requestId,
        },
        tx,
      );
    });

    const documents = await listCaseDocuments(caseRow.id);
    const document = documents.find((entry) => entry.id === documentId) ?? null;

    // The assigned verifier is told that a document is waiting for them.
    if (caseRow.assignedVerifierId) {
      await queueNotification({
        event: "DOCUMENT_UPLOADED",
        recipientUserId: caseRow.assignedVerifierId,
        caseId: caseRow.id,
        deduplicationKey: `document-uploaded-${versionId}`,
        variables: {
          caseNumber: caseRow.caseNumber,
          candidateName: profile.fullName,
          documentLabel: requirement.label,
        },
      });
    }

    // A replacement uploaded against an open clarification is a resubmission.
    const openClarifications = await db
      .select({
        id: schema.clarificationRequests.id,
        requestedBy: schema.clarificationRequests.requestedBy,
      })
      .from(schema.clarificationRequests)
      .where(
        and(
          eq(schema.clarificationRequests.caseId, caseRow.id),
          inArray(schema.clarificationRequests.status, ["OPEN", "RESPONDED"]),
        ),
      );

    for (const clarification of openClarifications) {
      if (clarification.requestedBy === req.principal!.userId) continue;
      await queueNotification({
        event: "CLARIFICATION_RESUBMITTED",
        recipientUserId: clarification.requestedBy,
        caseId: caseRow.id,
        deduplicationKey: `clarification-resubmitted-${versionId}-${clarification.id}`,
        variables: {
          candidateName: profile.fullName,
          caseNumber: caseRow.caseNumber,
        },
      });
    }

    res.status(201).json({ data: { document } });
  },
);

/**
 * Loads what the "I do not have this document" endpoints need, and enforces
 * who may use them: only the candidate who owns the case, only before the case
 * is submitted, and only for a requirement in their package.
 */
async function loadNotAvailableTarget(req: Request) {
  const { caseRow } = await resolveCase(req.principal!, param(req, "caseId"));
  if (req.principal!.candidateProfileId !== caseRow.profileId) {
    throw forbidden("Only the candidate can say they do not have a document");
  }
  if (caseRow.status !== "DOCUMENT_UPLOAD_IN_PROGRESS") {
    throw conflict("Your case has been submitted, so this can no longer be changed. Please contact HR.");
  }
  const { db } = getDatabase();
  const [requirement] = await db
    .select()
    .from(schema.documentRequirements)
    .where(
      and(
        eq(schema.documentRequirements.id, param(req, "requirementId")),
        eq(schema.documentRequirements.packageId, caseRow.packageId),
      ),
    )
    .limit(1);
  if (!requirement) throw notFound("That document is not part of your background verification");
  const [document] = await db
    .select()
    .from(schema.documents)
    .where(and(eq(schema.documents.caseId, caseRow.id), eq(schema.documents.requirementId, requirement.id)))
    .limit(1);
  return { caseRow, requirement, document };
}

/**
 * PUT /api/cases/:caseId/documents/:requirementId/not-available
 *
 * The candidate says they do not have this document and why. It then counts
 * as done for submission, and the verifier sees the reason.
 */
documentsRouter.put(
  "/cases/:caseId/documents/:requirementId/not-available",
  requirePrincipal,
  validate({ params: requirementParams, body: markDocumentNotAvailableSchema }),
  async (req, res) => {
    const { caseRow, requirement, document } = await loadNotAvailableTarget(req);
    if (!requirement.allowNotAvailable) {
      throw validationError(`${requirement.label} is required and cannot be skipped.`);
    }
    if (document?.currentVersionId) {
      throw conflict("You have already uploaded a file for this document.");
    }

    const reason = (req.body as { reason: string }).reason;
    const { db } = getDatabase();
    const documentId = document?.id ?? newId();
    await db.transaction(async (tx) => {
      if (document) {
        await tx
          .update(schema.documents)
          .set({ status: "NOT_AVAILABLE", notAvailableReason: reason, updatedAt: new Date() })
          .where(eq(schema.documents.id, document.id));
      } else {
        await tx.insert(schema.documents).values({
          id: documentId,
          caseId: caseRow.id,
          profileId: caseRow.profileId,
          requirementId: requirement.id,
          documentTypeId: requirement.documentTypeId,
          label: requirement.label,
          status: "NOT_AVAILABLE",
          notAvailableReason: reason,
          versionCount: 0,
        });
      }
      await recordAudit(
        {
          action: "DOCUMENT_MARKED_NOT_AVAILABLE",
          actorId: req.principal!.userId,
          actorName: req.principal!.fullName,
          actorRole: req.principal!.roles[0] ?? null,
          entityType: "document",
          entityId: documentId,
          caseId: caseRow.id,
          candidateId: req.principal!.candidateId ?? null,
          previousValue: { status: document?.status ?? "MISSING" },
          newValue: { status: "NOT_AVAILABLE", requirement: requirement.label, reason },
          ipAddress: req.ipAddress ?? null,
          userAgent: req.userAgent ?? null,
          requestId: req.requestId,
        },
        tx,
      );
    });

    const documents = await listCaseDocuments(caseRow.id, { forCandidate: true });
    res.status(200).json({ data: { document: documents.find((entry) => entry.id === documentId) ?? null } });
  },
);

/**
 * DELETE /api/cases/:caseId/documents/:requirementId/not-available
 *
 * Takes back "I do not have this document", so the candidate can upload it.
 */
documentsRouter.delete(
  "/cases/:caseId/documents/:requirementId/not-available",
  requirePrincipal,
  validate({ params: requirementParams }),
  async (req, res) => {
    const { caseRow, requirement, document } = await loadNotAvailableTarget(req);
    if (!document || document.status !== "NOT_AVAILABLE") {
      throw conflict("This document is not marked as unavailable.");
    }
    const { db } = getDatabase();
    await db.transaction(async (tx) => {
      await tx
        .update(schema.documents)
        .set({ status: "MISSING", notAvailableReason: null, updatedAt: new Date() })
        .where(eq(schema.documents.id, document.id));
      await recordAudit(
        {
          action: "DOCUMENT_NOT_AVAILABLE_WITHDRAWN",
          actorId: req.principal!.userId,
          actorName: req.principal!.fullName,
          actorRole: req.principal!.roles[0] ?? null,
          entityType: "document",
          entityId: document.id,
          caseId: caseRow.id,
          candidateId: req.principal!.candidateId ?? null,
          previousValue: { status: "NOT_AVAILABLE", reason: document.notAvailableReason },
          newValue: { status: "MISSING", requirement: requirement.label },
          ipAddress: req.ipAddress ?? null,
          userAgent: req.userAgent ?? null,
          requestId: req.requestId,
        },
        tx,
      );
    });
    const documents = await listCaseDocuments(caseRow.id, { forCandidate: true });
    res.status(200).json({ data: { document: documents.find((entry) => entry.id === document.id) ?? null } });
  },
);

/**
 * GET /api/documents/:documentId/versions
 */
documentsRouter.get(
  "/documents/:documentId/versions",
  requirePrincipal,
  validate({ params: documentParams }),
  async (req, res) => {
    const { db } = getDatabase();
    const [document] = await db
      .select()
      .from(schema.documents)
      .where(eq(schema.documents.id, param(req, "documentId")))
      .limit(1);
    if (!document) throw notFound("Document not found");
    await resolveCase(req.principal!, document.caseId);

    const versions = await listDocumentVersions(document.id);
    res.status(200).json({ data: versions });
  },
);

/**
 * GET /api/documents/:documentId/versions/:versionId/download
 *
 * Streams a stored file. The path is never derived from the original
 * filename, and the file is only served after the caller's access to the case
 * has been resolved.
 */
documentsRouter.get(
  "/documents/:documentId/versions/:versionId/download",
  requirePrincipal,
  validate({ params: versionParams }),
  async (req, res) => {
    const { db } = getDatabase();
    const [version] = await db
      .select()
      .from(schema.documentVersions)
      .where(
        and(
          eq(schema.documentVersions.id, param(req, "versionId")),
          eq(schema.documentVersions.documentId, param(req, "documentId")),
        ),
      )
      .limit(1);
    if (!version) throw notFound("Document version not found");

    const [document] = await db
      .select()
      .from(schema.documents)
      .where(eq(schema.documents.id, param(req, "documentId")))
      .limit(1);
    if (!document) throw notFound("Document not found");

    await resolveCase(req.principal!, document.caseId);

    if (!req.principal!.permissions.has("case:read:own" as never)) {
      // Only staff with a verification or profile permission may download a
      // document belonging to a case they are working on.
      if (!req.principal!.permissions.has("verification:read" as never)) {
        throw forbidden("You are not permitted to download this document");
      }
    }

    // Check the file exists BEFORE auditing or sending headers: a missing file
    // must be a clean 404, not a response whose Content-Length promises bytes
    // that never arrive.
    const filePath = await locateStoredFile(version.storageKey);

    await recordAudit({
      action: "DOCUMENT_DOWNLOADED",
      actorId: req.principal!.userId,
      actorName: req.principal!.fullName,
      actorRole: req.principal!.roles[0] ?? null,
      entityType: "document_version",
      entityId: version.id,
      caseId: document.caseId,
      newValue: { documentId: document.id, versionNumber: version.versionNumber },
      ipAddress: req.ipAddress ?? null,
      userAgent: req.userAgent ?? null,
      requestId: req.requestId,
    });

    sendStoredFile(res, filePath, version, "attachment");
  },
);

documentsRouter.get(
  "/documents/:documentId/versions/:versionId/view",
  requirePrincipal,
  validate({ params: versionParams }),
  async (req, res) => {
    const { db } = getDatabase();
    const [version] = await db
      .select()
      .from(schema.documentVersions)
      .where(
        and(
          eq(schema.documentVersions.id, param(req, "versionId")),
          eq(schema.documentVersions.documentId, param(req, "documentId")),
        ),
      )
      .limit(1);
    if (!version) throw notFound("Document version not found");

    const [document] = await db
      .select()
      .from(schema.documents)
      .where(eq(schema.documents.id, param(req, "documentId")))
      .limit(1);
    if (!document) throw notFound("Document not found");

    await resolveCase(req.principal!, document.caseId);

    if (!req.principal!.permissions.has("case:read:own" as never)) {
      if (!req.principal!.permissions.has("verification:read" as never)) {
        throw forbidden("You are not permitted to view this document");
      }
    }

    // Check the file exists BEFORE auditing or sending headers: a missing file
    // must be a clean 404, not a response whose Content-Length promises bytes
    // that never arrive.
    const filePath = await locateStoredFile(version.storageKey);

    await recordAudit({
      action: "DOCUMENT_VIEWED",
      actorId: req.principal!.userId,
      actorName: req.principal!.fullName,
      actorRole: req.principal!.roles[0] ?? null,
      entityType: "document_version",
      entityId: version.id,
      caseId: document.caseId,
      newValue: { documentId: document.id, versionNumber: version.versionNumber },
      ipAddress: req.ipAddress ?? null,
      userAgent: req.userAgent ?? null,
      requestId: req.requestId,
    });

    sendStoredFile(res, filePath, version, "inline");
  },
);

/**
 * GET /api/documents/:documentId
 *
 * Reading a document's metadata is a sensitive access and is audited as a
 * document view, alongside the download.
 */
documentsRouter.get(
  "/documents/:documentId",
  requirePrincipal,
  validate({ params: documentParams }),
  async (req, res) => {
    const { db } = getDatabase();
    const [document] = await db
      .select()
      .from(schema.documents)
      .where(eq(schema.documents.id, param(req, "documentId")))
      .limit(1);
    if (!document) throw notFound("Document not found");
    await resolveCase(req.principal!, document.caseId);

    const documents = await listCaseDocuments(document.caseId);
    const payload = documents.find((entry) => entry.id === document.id) ?? null;

    await recordAudit({
      action: "DOCUMENT_VIEWED",
      actorId: req.principal!.userId,
      actorName: req.principal!.fullName,
      actorRole: req.principal!.roles[0] ?? null,
      entityType: "document",
      entityId: document.id,
      caseId: document.caseId,
      newValue: { documentId: document.id, versionCount: document.versionCount },
      ipAddress: req.ipAddress ?? null,
      userAgent: req.userAgent ?? null,
      requestId: req.requestId,
    });

    res.status(200).json({ data: payload });
  },
);

export { requirePermission };

/** Resolves a storage key to a file on disk, or 404s if the file is gone. */
async function locateStoredFile(storageKey: string): Promise<string> {
  const filePath = resolveStoragePath(storageKey);
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("not a file");
  } catch {
    throw notFound("The document file is not available on the server. Ask the candidate to upload it again.");
  }
  return filePath;
}

function sendStoredFile(
  res: Response,
  filePath: string,
  version: { mimeType: string; sizeBytes: number; originalFilename: string },
  disposition: "attachment" | "inline",
): void {
  res.setHeader("Content-Type", version.mimeType);
  res.setHeader("Content-Length", String(version.sizeBytes));
  res.setHeader(
    "Content-Disposition",
    `${disposition}; filename*=UTF-8''${encodeURIComponent(version.originalFilename)}`,
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  const stream = createReadStream(filePath);
  stream.on("error", () => {
    // Headers may already be on the wire; the only safe move is to abort.
    if (!res.headersSent) res.status(500).end();
    else res.destroy();
  });
  stream.pipe(res);
}
