import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Award,
  BadgeCheck,
  Briefcase,
  Building2,
  CalendarCheck,
  CheckCircle,
  ClipboardList,
  Download,
  Eye,
  FileStack,
  FileText,
  Gauge,
  History,
  Layers,
  MessageCircleQuestion,
  MessagesSquare,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";
import { ApiError, apiBlob, request } from "../../lib/api";
import { EmptyState, ErrorState, LoadingBlock, StatusBadge } from "../../components/States";
import { GradientBar, HeroPill, IconChip, PageHero, SectionHeading, accentFor, type Accent } from "../../components/StaffUI";

interface CaseDetail {
  id: string;
  caseNumber: string;
  candidateId: string;
  candidateName: string;
  candidateEmail: string;
  company: string | null;
  department: string | null;
  position: string | null;
  packageName: string;
  status: string;
  assignedVerifierName: string | null;
  assignedReviewerName: string | null;
  submittedAt: string | null;
  score: number | null;
  scoreOutcome: string | null;
  eligibilityResult: string | null;
  openClarificationCount: number;
  experienceLevel: "FRESHER" | "EXPERIENCED" | null;
  profileCompletion: { completed: number; total: number; percentage: number };
  documentCompletion: { completed: number; total: number; percentage: number };
  submissionReady: boolean;
  version: number;
  profileValues: { fieldKey: string; valueText: string | null }[];
}

interface HistoryRow {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  actorName: string | null;
  actorRole: string | null;
  reason: string | null;
  createdAt: string;
}

interface CheckRow {
  id: string;
  label: string;
  checkTypeCode: string;
  isMandatory: boolean;
  status: string;
  outcomeCode: string | null;
  verifierName: string | null;
  remarks: string | null;
  evidenceReference: string | null;
  completedAt: string | null;
}

interface DocumentRow {
  id: string;
  label: string;
  status: string;
  versionCount: number;
  /** False when the candidate was not asked for it (e.g. payslips for a fresher). */
  applicable: boolean;
  requiredForCandidate: boolean;
  notAvailableReason: string | null;
  currentVersion: {
    id: string;
    originalFilename: string;
    sizeBytes: number;
    uploadedAt: string;
    uploadedBy: string;
    mimeType: string;
    malwareScanStatus: string;
  } | null;
}

interface DocumentVersion {
  id: string;
  versionNumber: number;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedBy: string | null;
  isCurrent: boolean;
  malwareScanStatus: string;
}

interface Clarification {
  id: string;
  checkId: string | null;
  documentId: string | null;
  issueSummary: string;
  requiredAction: string;
  remarks: string | null;
  dueDate: string | null;
  status: "OPEN" | "RESPONDED" | "CLOSED" | "CANCELLED";
  requestedById: string;
  requestedByName: string | null;
  requestedAt: string;
  respondedAt: string | null;
  responseText: string | null;
  closedAt: string | null;
  closeReason: string | null;
  isOverdue: boolean;
}

export function CaseDetailPage() {
  const { caseId } = useParams<{ caseId: string }>();
  const queryClient = useQueryClient();
  const [versionsFor, setVersionsFor] = useState<string | null>(null);
  const [docError, setDocError] = useState<string | null>(null);

  const viewDocument = async (documentId: string, versionId: string) => {
    setDocError(null);
    try {
      const blob = await apiBlob(`/documents/${documentId}/versions/${versionId}/view`);
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setDocError(err instanceof ApiError ? err.message : "Failed to open document");
    }
  };

  const downloadDocument = async (documentId: string, versionId: string, filename: string) => {
    setDocError(null);
    try {
      const blob = await apiBlob(`/documents/${documentId}/versions/${versionId}/download`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setDocError(err instanceof ApiError ? err.message : "Failed to download document");
    }
  };

  const detail = useQuery({
    queryKey: ["ops", "case", caseId],
    queryFn: () => request<CaseDetail>(`/cases/${caseId}`),
    enabled: Boolean(caseId),
    refetchInterval: 30_000,
  });

  const checks = useQuery({
    queryKey: ["ops", "case", caseId, "checks"],
    queryFn: () => request<CheckRow[]>(`/cases/${caseId}/checks`),
    enabled: Boolean(caseId),
  });

   const documents = useQuery({
    queryKey: ["ops", "case", caseId, "documents"],
    queryFn: () => request<DocumentRow[]>(`/cases/${caseId}/documents`),
    enabled: Boolean(caseId),
  });

  const clarifications = useQuery({
    queryKey: ["ops", "case", caseId, "clarifications"],
    queryFn: () =>
      request<Clarification[]>(`/cases/${caseId}/clarifications`),
    enabled: Boolean(caseId),
  });

  const versions = useQuery({
    queryKey: ["ops", "document-versions", versionsFor],
    queryFn: () => request<DocumentVersion[]>(`/documents/${versionsFor}/versions`),
    enabled: Boolean(versionsFor),
  });

  const history = useQuery({
    queryKey: ["ops", "case", caseId, "history"],
    queryFn: () => request<HistoryRow[]>(`/cases/${caseId}/history`),
    enabled: Boolean(caseId),
  });

  const clarify = useMutation({
    mutationFn: (input: { issueSummary: string; requiredAction: string; checkId?: string }) =>
      request(`/cases/${caseId}/clarifications`, { method: "POST", body: input }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["ops", "case", caseId] });
    },
  });

  if (detail.isLoading) return <LoadingBlock label="Loading case" />;
  if (detail.isError) {
    return (
      <ErrorState
        title="We could not load this case"
        message={detail.error instanceof Error ? detail.error.message : undefined}
        onRetry={() => void detail.refetch()}
      />
    );
  }

  const data = detail.data;
  if (!data) return <LoadingBlock label="Loading case" />;

  return (
    <div className="space-y-6">
      <PageHero
        icon={UserRound}
        accent={accentFor(data.candidateId)}
        back={{ to: "/ops", label: "All cases" }}
        eyebrow={data.packageName}
        title={data.candidateName}
        description={
          <a href={`mailto:${data.candidateEmail}`} className="break-all font-medium text-blue-700 hover:underline">
            {data.candidateEmail}
          </a>
        }
        actions={
          <>
            <Link className="btn-secondary" to={`/ops/cases/${data.id}/report`}>
              <Download className="h-4 w-4" aria-hidden={true} />
              View report
            </Link>
            <Link to={`/ops/cases/${data.id}/verification`} className="btn-primary">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              Verification
            </Link>
          </>
        }
      >
        <StatusBadge tone={data.status === "BGV_APPROVED" ? "success" : "info"}>
          {data.status.replace(/_/g, " ").toLowerCase()}
        </StatusBadge>
        <HeroPill label="Case" value={data.caseNumber} mono />
        <HeroPill label="Candidate ID" value={data.candidateId} mono />
        <ExperienceBadge level={data.experienceLevel} />
      </PageHero>

      <section className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <Detail icon={Briefcase} accent="blue" label="Position" value={data.position ?? "—"} />
        <Detail icon={Building2} accent="violet" label="Company" value={data.company ?? "—"} />
        <Detail icon={Layers} accent="sky" label="Department" value={data.department ?? "—"} />
        <Detail
          icon={Gauge}
          accent="emerald"
          label="Score"
          value={data.score === null ? "Not scored" : `${data.score.toFixed(2)}%`}
        />
        <Detail icon={UserCheck} accent="teal" label="Verifier" value={data.assignedVerifierName ?? "Unassigned"} />
        <Detail icon={BadgeCheck} accent="rose" label="Reviewer" value={data.assignedReviewerName ?? "Unassigned"} />
        <Detail
          icon={CalendarCheck}
          accent="amber"
          label="Submitted"
          value={data.submittedAt ? new Date(data.submittedAt).toLocaleDateString() : "Not submitted"}
        />
        <Detail icon={Award} accent="violet" label="Eligibility" value={data.eligibilityResult ?? "Pending"} />
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        <CompletionCard
          icon={ClipboardList}
          accent="blue"
          title="Profile completion"
          completed={data.profileCompletion.completed}
          total={data.profileCompletion.total}
          percentage={data.profileCompletion.percentage}
        />
        <CompletionCard
          icon={FileStack}
          accent="emerald"
          title="Document completion"
          completed={data.documentCompletion.completed}
          total={data.documentCompletion.total}
          percentage={data.documentCompletion.percentage}
        />
      </section>

      {data.submissionReady ? null : (
        <div className="flex items-start gap-4 rounded-2xl border border-amber-200 bg-gradient-to-r from-amber-50 to-orange-50 p-5 text-sm text-amber-900">
          <IconChip icon={AlertTriangle} accent="amber" />
          <div>
            <p className="font-bold">Submission blocked</p>
            <p className="mt-0.5">
              The candidate has not completed all required profile fields
              ({data.profileCompletion.total - data.profileCompletion.completed} missing)
              and/or documents ({data.documentCompletion.total - data.documentCompletion.completed} missing).
            </p>
          </div>
        </div>
      )}

      {data.openClarificationCount > 0 ? (
        <div className="flex items-center gap-4 rounded-2xl border border-rose-200 bg-gradient-to-r from-rose-50 to-pink-50 p-5 text-sm text-rose-900">
          <IconChip icon={MessageCircleQuestion} accent="rose" />
          <p className="font-bold">{data.openClarificationCount} open clarification(s) pending candidate response</p>
        </div>
      ) : null}

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={ShieldCheck} accent="violet" title="Verification checks" />
        {checks.isLoading ? (
          <div className="mt-4">
            <LoadingBlock label="Loading checks" />
          </div>
        ) : (checks.data ?? []).length === 0 ? (
          <div className="mt-4">
            <EmptyState title="No checks have been created for this case" />
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-ink-200">
            {(checks.data ?? []).map((check) => (
              <li key={check.id} className="flex flex-wrap items-start gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink-900">
                    {check.label}
                    {check.isMandatory ? (
                      <span className="ml-2 text-xs font-normal text-ink-500">Required</span>
                    ) : null}
                  </p>
                  {check.remarks ? (
                    <p className="mt-0.5 text-sm text-ink-600">{check.remarks}</p>
                  ) : null}
                  {check.evidenceReference ? (
                    <p className="mt-0.5 text-xs text-ink-500">
                      Reference: {check.evidenceReference}
                    </p>
                  ) : null}
                  {check.verifierName ? (
                    <p className="mt-0.5 text-xs text-ink-500">Verified by {check.verifierName}</p>
                  ) : null}
                </div>
                <StatusBadge
                  tone={
                    check.status === "VERIFIED"
                      ? "success"
                      : check.status === "DISCREPANCY_FOUND" || check.status === "REJECTED"
                        ? "danger"
                        : check.status === "CLARIFICATION_REQUIRED"
                          ? "warning"
                          : "neutral"
                  }
                >
                  {check.status.replace(/_/g, " ").toLowerCase()}
                </StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </section>

        <section className="card p-5 sm:p-6">
          <SectionHeading
            icon={FileText}
            accent="blue"
            title="Documents"
            actions={
              <button
                type="button"
                className="btn-secondary text-xs"
                onClick={() => documents.refetch()}
                disabled={documents.isFetching}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${documents.isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
                Refresh
              </button>
            }
          />
          {docError ? (
            <p className="mt-4 text-sm text-red-600">{docError}</p>
          ) : null}
        {documents.isLoading ? (
          <div className="mt-4">
            <LoadingBlock label="Loading documents" />
          </div>
        ) : (documents.data ?? []).length === 0 ? (
          <div className="mt-4">
            <EmptyState title="No documents uploaded yet" />
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-ink-200">
            {(documents.data ?? []).map((document) => (
              <li key={document.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink-900">{document.label}</p>
                  {document.currentVersion ? (
                    <>
                      <p className="mt-0.5 text-xs text-ink-500">
                        {document.currentVersion.originalFilename} · v{document.versionCount} ·{" "}
                        {formatBytes(document.currentVersion.sizeBytes)}
                      </p>
                      <p className="mt-0.5 text-xs text-ink-400">
                        Uploaded {new Date(document.currentVersion.uploadedAt).toLocaleString()}
                        {document.currentVersion.malwareScanStatus === "CLEAN" ? (
                          <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-medium text-emerald-800">
                            Scan OK
                          </span>
                        ) : document.currentVersion.malwareScanStatus === "INFECTED" ? (
                          <span className="ml-1 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-800">
                            Malware detected
                          </span>
                        ) : null}
                      </p>
                    </>
                  ) : document.status === "NOT_AVAILABLE" ? (
                    <p className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900 ring-1 ring-inset ring-amber-200">
                      <span className="font-semibold">Candidate does not have this document.</span> Reason:{" "}
                      {document.notAvailableReason}
                    </p>
                  ) : !document.applicable ? (
                    <p className="mt-0.5 text-xs text-ink-500">Not asked of this candidate</p>
                  ) : (
                    <p className="mt-0.5 text-xs text-ink-500">
                      Not uploaded{document.requiredForCandidate ? "" : " (optional)"}
                    </p>
                  )}
                </div>
                <StatusBadge
                  tone={
                    document.status === "ACCEPTED"
                      ? "success"
                      : document.status === "NOT_AVAILABLE"
                        ? "warning"
                        : !document.applicable && !document.currentVersion
                          ? "neutral"
                          : "info"
                  }
                >
                  {!document.applicable && !document.currentVersion && document.status === "MISSING"
                    ? "not needed"
                    : document.status.replace(/_/g, " ").toLowerCase()}
                </StatusBadge>
                {document.currentVersion ? (
                  <button
                    type="button"
                    className="btn-secondary text-xs"
                    onClick={() => setVersionsFor(document.id)}
                  >
                    <History className="h-4 w-4" aria-hidden={true} />
                    {document.versionCount} version(s)
                  </button>
                ) : null}
                {document.currentVersion ? (
                  <>
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      onClick={() => viewDocument(document.id, document.currentVersion!.id)}
                    >
                      <Eye className="h-4 w-4" aria-hidden={true} />
                      View
                    </button>
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      onClick={() =>
                        downloadDocument(document.id, document.currentVersion!.id, document.currentVersion!.originalFilename)
                      }
                    >
                      <Download className="h-4 w-4" aria-hidden={true} />
                      Download
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={UserRound} accent="sky" title="Profile details" />
        {data.profileValues.length === 0 ? (
          <p className="mt-2 text-sm text-ink-500">No profile fields recorded.</p>
        ) : (
          <table className="mt-3 w-full table-fixed overflow-hidden rounded-xl text-left text-sm ring-1 ring-slate-200">
            <thead className="border-b border-slate-200 bg-gradient-to-r from-blue-50/80 via-white to-violet-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="w-1/3 px-3 py-2">Field</th>
                <th scope="col" className="px-3 py-2">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.profileValues.map((field) => (
                <tr key={field.fieldKey}>
                  <td className="px-3 py-2 font-medium text-ink-900">
                    {field.fieldKey.replace(/([A-Z])/g, " $1").replace(/^./, (str) => str.toUpperCase())}
                  </td>
                  <td className="px-3 py-2 text-sm text-ink-700 break-words">{field.valueText}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {versionsFor && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Document version history"
        >
          <div className="w-full max-w-2xl rounded-2xl bg-white p-6 shadow-2xl ring-1 ring-slate-200">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-ink-900">Document version history</h2>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setVersionsFor(null)}
              >
                <X className="h-4 w-4" aria-hidden={true} />
              </button>
            </div>
            {versions.isLoading ? (
              <div className="mt-4">
                <LoadingBlock label="Loading versions" />
              </div>
            ) : (versions.data ?? []).length === 0 ? (
              <p className="mt-4 text-sm text-ink-500">No versions available.</p>
            ) : (
              <ul className="mt-4 divide-y divide-ink-200">
                {(versions.data ?? []).map((version) => (
                  <li key={version.id} className="flex flex-wrap items-center gap-3 py-3">
                    <span className="font-mono text-sm text-ink-700">v{version.versionNumber}</span>
                    <span className="min-w-0 flex-1 truncate text-sm text-ink-800">
                      {version.originalFilename}
                    </span>
                    <span className="text-xs text-ink-500">
                      {formatBytes(version.sizeBytes)} ·{" "}
                      {new Date(version.uploadedAt).toLocaleDateString()}
                    </span>
                    {version.malwareScanStatus === "CLEAN" ? (
                      <span className="text-xs font-medium text-emerald-700">Scan OK</span>
                    ) : version.malwareScanStatus === "INFECTED" ? (
                      <span className="text-xs font-medium text-red-700">Malware</span>
                    ) : null}
                    {version.isCurrent && (
                      <span className="text-xs font-medium text-brand-700">Current</span>
                    )}
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      onClick={() => viewDocument(versionsFor, version.id)}
                    >
                      <Eye className="h-4 w-4" aria-hidden={true} />
                      View
                    </button>
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      onClick={() =>
                        downloadDocument(versionsFor, version.id, version.originalFilename)
                      }
                    >
                      <Download className="h-4 w-4" aria-hidden={true} />
                      Download
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {clarifications.data && clarifications.data.length > 0 ? (
        <section className="card p-5 sm:p-6">
          <SectionHeading
            icon={MessagesSquare}
            accent="amber"
            title="Clarification thread"
            description="History of clarification requests and candidate responses for this case."
          />
          <div className="mt-4 space-y-4">
            {clarifications.data.map((clarification) => (
              <div key={clarification.id} className="rounded-xl border-l-4 border-amber-300 bg-amber-50/40 p-4">
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-ink-900">
                      {clarification.requestedByName ?? "System"} asked:
                    </p>
                    <p className="mt-0.5 text-sm text-ink-700">{clarification.issueSummary}</p>
                    {clarification.requiredAction ? (
                      <p className="mt-1 text-sm text-ink-600">
                        <span className="font-medium">Action required:</span> {clarification.requiredAction}
                      </p>
                    ) : null}
                    {clarification.remarks ? (
                      <p className="mt-1 text-sm text-ink-600">{clarification.remarks}</p>
                    ) : null}
                    {clarification.dueDate ? (
                      <p className="mt-1 text-xs text-ink-500">
                        Due: {new Date(clarification.dueDate).toLocaleDateString()}
                        {clarification.isOverdue ? " (overdue)" : ""}
                      </p>
                    ) : null}
                  </div>
                  <span className="text-xs text-ink-500">
                    {new Date(clarification.requestedAt).toLocaleString()}
                  </span>
                </div>

                {clarification.responseText ? (
                  <div className="rounded-xl bg-white p-3 ring-1 ring-slate-200">
                    <p className="text-sm font-semibold text-ink-900">Candidate responded:</p>
                    <p className="mt-1 text-sm text-ink-800">{clarification.responseText}</p>
                    {clarification.respondedAt ? (
                      <p className="mt-1 text-xs text-ink-500">
                        Responded {new Date(clarification.respondedAt).toLocaleString()}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-sm text-ink-500 italic">Awaiting candidate response</p>
                )}

                {clarification.closedAt ? (
                  <div className="mt-2 text-xs text-ink-500">
                    Closed: {clarification.closeReason ?? ""} (
                    {new Date(clarification.closedAt).toLocaleString()})
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="card p-5 sm:p-6">
        <SectionHeading
          icon={MessageCircleQuestion}
          accent="rose"
          title="Request clarification"
          description="Ask the candidate for a specific item. The request is recorded against the case and the candidate is notified."
        />
        <ClarificationForm
          onSubmit={(input) => clarify.mutate(input)}
          pending={clarify.isPending}
          error={
            clarify.error instanceof ApiError
              ? clarify.error.message
              : clarify.isError
                ? "The clarification request could not be created."
                : null
          }
        />
      </section>

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={History} accent="slate" title="Case history" />
        {history.isLoading ? (
          <div className="mt-4">
            <LoadingBlock label="Loading history" />
          </div>
        ) : (
          <ol className="mt-4 space-y-4 border-l-2 border-blue-100 pl-5">
            {(history.data ?? []).map((entry) => (
              <li key={entry.id} className="relative">
                <span className="absolute -left-[27px] top-1 h-3 w-3 rounded-full bg-gradient-to-br from-blue-500 to-violet-500 ring-4 ring-white" aria-hidden="true" />
                <p className="text-sm font-medium text-ink-900">
                  {entry.fromStatus ? `${entry.fromStatus} → ` : ""}
                  {entry.toStatus.replace(/_/g, " ").toLowerCase()}
                </p>
                <p className="text-xs text-ink-500">
                  {entry.actorName ?? "System"}
                  {entry.actorRole ? ` (${entry.actorRole})` : ""} ·{" "}
                  {new Date(entry.createdAt).toLocaleString()}
                </p>
                {entry.reason ? <p className="mt-0.5 text-sm text-ink-600">{entry.reason}</p> : null}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function Detail({ icon, accent, label, value }: { icon: LucideIcon; accent: Accent; label: string; value: string }) {
  return (
    <div className="card flex flex-col items-start gap-2 p-3 sm:flex-row sm:items-center sm:gap-3 sm:p-4">
      <IconChip icon={icon} accent={accent} size="sm" />
      <div className="min-w-0 max-w-full">
        <p className="text-xs font-semibold text-slate-500">{label}</p>
        <p className="mt-0.5 break-words text-sm font-bold text-slate-900">{value}</p>
      </div>
    </div>
  );
}

function CompletionCard({
  icon,
  accent,
  title,
  completed,
  total,
  percentage,
}: {
  icon: LucideIcon;
  accent: Accent;
  title: string;
  completed: number;
  total: number;
  percentage: number;
}) {
  const rounded = Math.round(percentage);
  return (
    <div className="card p-5 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <SectionHeading icon={icon} accent={accent} title={title} />
        <span className="text-2xl font-extrabold tabular-nums text-slate-900">{rounded}%</span>
      </div>
      <GradientBar percent={rounded} accent={rounded >= 100 ? "emerald" : accent} className="mt-4 h-2.5" />
      <p className="mt-2 text-xs font-medium text-slate-500">
        {completed} of {total} done
        {rounded >= 100 ? (
          <CheckCircle className="ml-1 inline h-3.5 w-3.5 text-emerald-600" aria-label="complete" />
        ) : null}
      </p>
    </div>
  );
}

function ClarificationForm({
  onSubmit,
  pending,
  error,
}: {
  onSubmit: (input: { issueSummary: string; requiredAction: string }) => void;
  pending: boolean;
  error: string | null;
}) {
  const [issueSummary, setIssueSummary] = useState("");
  const [requiredAction, setRequiredAction] = useState("");

  return (
    <form
      className="mt-4 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ issueSummary, requiredAction });
        setIssueSummary("");
        setRequiredAction("");
      }}
    >
      <div>
        <label className="label" htmlFor="issueSummary">
          Issue
        </label>
        <input
          id="issueSummary"
          className="input"
          placeholder="Address proof is not legible"
          value={issueSummary}
          onChange={(event) => setIssueSummary(event.target.value)}
          required
        />
      </div>
      <div>
        <label className="label" htmlFor="requiredAction">
          Required action
        </label>
        <textarea
          id="requiredAction"
          className="input min-h-20"
          placeholder="Upload a clearer scan of the utility bill showing the address and the last three months."
          value={requiredAction}
          onChange={(event) => setRequiredAction(event.target.value)}
          required
        />
      </div>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="btn-primary" disabled={pending}>
        {pending ? "Sending…" : "Request clarification"}
      </button>
    </form>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Fresher / experienced, as the candidate stated it. */
function ExperienceBadge({ level }: { level: "FRESHER" | "EXPERIENCED" | null }) {
  if (level === "FRESHER") {
    return (
      <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-xs font-semibold text-sky-800 ring-1 ring-inset ring-sky-200">
        Fresher · employment checks do not apply
      </span>
    );
  }
  if (level === "EXPERIENCED") {
    return (
      <span className="rounded-full bg-violet-50 px-2.5 py-0.5 text-xs font-semibold text-violet-800 ring-1 ring-inset ring-violet-200">
        Experienced
      </span>
    );
  }
  return (
    <span className="rounded-full bg-ink-100 px-2.5 py-0.5 text-xs font-semibold text-ink-600">
      Fresher / experienced not stated yet
    </span>
  );
}
