import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Archive,
  BadgeCheck,
  ClipboardCheck,
  FolderKanban,
  Inbox,
  MessageCircleQuestion,
  Scale,
  Search,
  SearchCheck,
  TrendingDown,
  type LucideIcon,
} from "lucide-react";
import { request, requestPage, toQueryString } from "../../lib/api";
import { toggleCaseDisable, fetchCaseHistory } from "../../lib/api";
import { EmptyState, ErrorState, InlineError, LoadingBlock, StatusBadge } from "../../components/States";
import { GradientBar, HeroPill, Initial, PageHero, Segmented, StatTile, accentFor, type Accent } from "../../components/StaffUI";
import { useAuth } from "../../lib/auth-context";

interface CaseListItem {
  id: string;
  caseNumber: string;
  candidateId: string;
  candidateName: string;
  candidateEmail: string;
  company: string | null;
  department: string | null;
  position: string | null;
  status: string;
  disabledAt: string | null;
  disabled: boolean;
  assignedVerifierName: string | null;
  score: number | null;
  scoreOutcome: string | null;
  documentCompletion: number;
  experienceLevel?: "FRESHER" | "EXPERIENCED" | null;
  submittedAt: string | null;
  updatedAt: string;
}

interface QueueCounts {
  total: number;
  byStatus: Record<string, number>;
  awaitingClarification: number;
  belowThreshold: number;
}

const statusTone: Record<string, "neutral" | "info" | "success" | "warning" | "danger"> = {
  DRAFT: "neutral",
  BGV_INVITED: "neutral",
  REGISTRATION_PENDING: "neutral",
  DOCUMENT_UPLOAD_IN_PROGRESS: "warning",
  SUBMITTED: "info",
  VERIFICATION_IN_PROGRESS: "info",
  CLARIFICATION_REQUIRED: "warning",
  VERIFICATION_COMPLETED: "info",
  BGV_SCORE_GENERATED: "info",
  BGV_REVIEW_REQUIRED: "warning",
  BELOW_BGV_ELIGIBILITY_THRESHOLD: "danger",
  BGV_APPROVED: "success",
  ELIGIBLE_FOR_FINAL_INTERVIEW: "success",
  CLOSED: "neutral",
};

/** Short status names so the Status column stays narrow; the full name is in the tooltip. */
const statusLabel: Record<string, string> = {
  DRAFT: "Draft",
  BGV_INVITED: "Invited",
  REGISTRATION_PENDING: "Registering",
  DOCUMENT_UPLOAD_IN_PROGRESS: "Collecting docs",
  SUBMITTED: "Submitted",
  VERIFICATION_IN_PROGRESS: "Verifying",
  CLARIFICATION_REQUIRED: "Clarification",
  VERIFICATION_COMPLETED: "Verified",
  BGV_SCORE_GENERATED: "Scored",
  BGV_REVIEW_REQUIRED: "Needs review",
  BELOW_BGV_ELIGIBILITY_THRESHOLD: "Below threshold",
  BGV_APPROVED: "Approved",
  ELIGIBLE_FOR_FINAL_INTERVIEW: "Eligible",
  CLOSED: "Closed",
};

function formatShortDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

const queueGroups: { key: string; label: string; icon: LucideIcon; accent: Accent }[] = [
  { key: "SUBMITTED", label: "Newly submitted", icon: Inbox, accent: "blue" },
  { key: "VERIFICATION_IN_PROGRESS", label: "Verification in progress", icon: SearchCheck, accent: "violet" },
  { key: "CLARIFICATION_REQUIRED", label: "Clarification required", icon: MessageCircleQuestion, accent: "amber" },
  { key: "VERIFICATION_COMPLETED", label: "Verification completed", icon: ClipboardCheck, accent: "sky" },
  { key: "BGV_REVIEW_REQUIRED", label: "Review required", icon: Scale, accent: "rose" },
  { key: "BELOW_BGV_ELIGIBILITY_THRESHOLD", label: "Below threshold", icon: TrendingDown, accent: "rose" },
  { key: "BGV_APPROVED", label: "Approved", icon: BadgeCheck, accent: "emerald" },
  { key: "CLOSED", label: "Closed", icon: Archive, accent: "slate" },
];

function greeting(): string {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

export function OpsDashboard() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string>("");
  const [page, setPage] = useState(1);
  const [confirmCaseId, setConfirmCaseId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<"disable" | "enable">("disable");
  const [view, setView] = useState<"active" | "history">("active");

  const disableCase = useMutation({
    mutationKey: ["disable-case"],
    mutationFn: ({ id, disabled }: { id: string; disabled: boolean }) =>
      toggleCaseDisable(id, disabled),
    onSuccess: async () => {
      setConfirmCaseId(null);
      await queryClient.invalidateQueries({ queryKey: ["ops", "cases"] });
    },
  });

  const counts = useQuery({
    queryKey: ["ops", "counts"],
    queryFn: () => request<QueueCounts>("/cases/queue-counts"),
  });

  const cases = useQuery({
    queryKey: ["ops", "cases", view, search, status, page],
    queryFn: () =>
      (view === "history"
        ? fetchCaseHistory({ page, pageSize: 25, search, status })
        : requestPage<CaseListItem>(
            `/cases${toQueryString({
              search: search || undefined,
              status: status || undefined,
              page,
              pageSize: 25,
            })}`,
          )) as Promise<{
        data: CaseListItem[];
        meta: { page: number; pageSize: number; total: number; totalPages: number };
      }>,
  });

  return (
    <div className="space-y-6">
      <PageHero
        icon={FolderKanban}
        eyebrow={`${greeting()}${user?.fullName ? `, ${user.fullName.split(" ")[0]}` : ""}`}
        title="Background verification cases"
        description="Only cases you are permitted to see are listed. Choose a tile to filter the list."
        actions={
          <Segmented
            label="Which cases"
            value={view}
            onChange={(next) => {
              setView(next);
              setPage(1);
            }}
            options={[
              { value: "active", label: "Active cases" },
              { value: "history", label: "Case history" },
            ]}
          />
        }
      >
        <HeroPill label="Total" value={counts.data?.total ?? "—"} />
        <HeroPill label="Awaiting clarification" value={counts.data?.awaitingClarification ?? 0} />
        <HeroPill label="Below threshold" value={counts.data?.belowThreshold ?? 0} />
      </PageHero>

      {view === "active" && (
        <section aria-label="Queue counts" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {counts.isLoading ? (
          <div className="sm:col-span-2 lg:col-span-4">
            <LoadingBlock label="Loading queue counts" />
          </div>
        ) : (
          queueGroups.map((group) => (
            <StatTile
              key={group.key}
              icon={group.icon}
              accent={group.accent}
              label={group.label}
              value={counts.data?.byStatus[group.key] ?? 0}
              active={status === group.key}
              onClick={() => {
                setStatus(status === group.key ? "" : group.key);
                setPage(1);
              }}
            />
          ))
        )}
      </section>
      )}

      <section className="card p-4">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
          }}
        >
          <div className="min-w-56 flex-1">
            <label className="label" htmlFor="search">
              Search
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
                aria-hidden="true"
              />
              <input
                id="search"
                className="input pl-9"
                placeholder="Candidate ID, name, email or case number"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="label" htmlFor="status">
              Status
            </label>
            <select
              id="status"
              className="input"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}
            >
              <option value="">All statuses</option>
              {queueGroups.map((group) => (
                <option key={group.key} value={group.key}>
                  {group.label}
                </option>
              ))}
            </select>
          </div>

          <button type="submit" className="btn-secondary">
            Apply
          </button>
        </form>
      </section>

      {cases.isLoading ? (
        <LoadingBlock label="Loading cases" />
      ) : cases.isError ? (
        <ErrorState
          title="We could not load the case list"
          message={cases.error instanceof Error ? cases.error.message : undefined}
          onRetry={() => void cases.refetch()}
        />
      ) : (cases.data?.data ?? []).length === 0 ? (
        <EmptyState
          title="No cases match these filters"
          description="Try a different status or clear the search."
          action={
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setSearch("");
                setStatus("");
              }}
            >
              Clear filters
            </button>
          }
        />
      ) : (
        <>
          {/* Phones, tablets and small laptops: one card per case */}
          <ul className="grid gap-3 sm:grid-cols-2 xl:hidden" aria-label="Background verification cases">
            {(cases.data?.data ?? []).map((item: CaseListItem) => {
              const docs = Math.round(item.documentCompletion);
              return (
                <li key={item.id} className="card p-4">
                  <div className="flex items-start gap-3">
                    <Initial name={item.candidateName} accent={accentFor(item.candidateId)} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <Link
                          to={`/ops/cases/${item.id}`}
                          className="min-w-0 truncate font-semibold text-slate-900 hover:text-blue-700"
                        >
                          {item.candidateName}
                        </Link>
                        <StatusBadge tone={statusTone[item.status] ?? "neutral"}>
                          {statusLabel[item.status] ?? item.status.replace(/_/g, " ").toLowerCase()}
                        </StatusBadge>
                      </div>
                      <p className="truncate text-xs text-blue-700">{item.candidateEmail}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-blue-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-blue-700 ring-1 ring-inset ring-blue-100">
                          {item.caseNumber}
                        </span>
                        {item.experienceLevel === "FRESHER" ? (
                          <span className="rounded-full bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-inset ring-sky-200">
                            Fresher
                          </span>
                        ) : null}
                        <span className="text-[11px] text-slate-400">Updated {formatShortDate(item.updatedAt)}</span>
                      </div>
                    </div>
                  </div>

                  <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 rounded-xl bg-slate-50 p-3 text-xs">
                    <div className="min-w-0">
                      <dt className="text-slate-500">Position</dt>
                      <dd className="truncate font-semibold text-slate-800">{item.position ?? "—"}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-slate-500">Verifier</dt>
                      <dd className="truncate font-semibold text-slate-800">{item.assignedVerifierName ?? "—"}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-slate-500">Score</dt>
                      <dd className="font-semibold tabular-nums text-slate-800">
                        {item.score === null ? "—" : `${item.score.toFixed(1)}%`}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-slate-500">Documents</dt>
                      <dd className="flex items-center gap-2">
                        <GradientBar
                          percent={docs}
                          accent={docs >= 100 ? "emerald" : docs >= 50 ? "blue" : "amber"}
                          className="h-1.5 flex-1"
                        />
                        <span className="font-semibold tabular-nums text-slate-800">{docs}%</span>
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-3 flex gap-2">
                    <Link to={`/ops/cases/${item.id}`} className="btn-primary flex-1 py-2 text-xs">
                      Open case
                    </Link>
                    <button
                      type="button"
                      className="btn-secondary py-2 text-xs"
                      disabled={disableCase.isPending}
                      onClick={() => {
                        setConfirmCaseId(item.id);
                        setConfirmAction(item.disabled ? "enable" : "disable");
                      }}
                    >
                      {item.disabled ? "Enable" : "Disable"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="card hidden overflow-x-auto xl:block">
            <table className="w-full min-w-[56rem] table-fixed text-left text-sm">
              <caption className="sr-only">Background verification cases</caption>
              <colgroup>
                <col className="w-[8.5rem] xl:w-[10rem]" />
                <col />
                <col className="w-[9rem] xl:w-[13rem]" />
                <col className="w-[9rem] xl:w-[11rem]" />
                <col className="w-[4.5rem] xl:w-[6rem]" />
                <col className="w-[7rem] xl:w-[10rem]" />
                <col className="w-[5.5rem] xl:w-[7rem]" />
              </colgroup>
              <thead className="border-b border-slate-200 bg-gradient-to-r from-blue-50/80 via-white to-violet-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-3 py-3">Case</th>
                  <th scope="col" className="px-3 py-3">Candidate</th>
                  <th scope="col" className="px-3 py-3">Position</th>
                  <th scope="col" className="px-3 py-3">Status</th>
                  <th scope="col" className="px-3 py-3 text-right">Score</th>
                  <th scope="col" className="px-3 py-3">Documents</th>
                  <th scope="col" className="px-3 py-3 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(cases.data?.data ?? []).map((item: CaseListItem) => {
                  const docs = Math.round(item.documentCompletion);
                  return (
                    <tr key={item.id} className="align-middle transition-colors hover:bg-blue-50/40">
                      <td className="px-3 py-3">
                        <Link
                          to={`/ops/cases/${item.id}`}
                          className="inline-flex whitespace-nowrap rounded-lg bg-blue-50 px-2 py-1 font-mono text-[11px] font-semibold text-blue-700 ring-1 ring-inset ring-blue-100 transition hover:bg-blue-100"
                        >
                          {item.caseNumber}
                        </Link>
                        <p className="mt-1 whitespace-nowrap text-[11px] text-slate-400" title="Last updated">
                          {formatShortDate(item.updatedAt)}
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Initial name={item.candidateName} accent={accentFor(item.candidateId)} />
                          <div className="min-w-0">
                            <p className="flex min-w-0 items-center gap-1.5">
                              <Link
                                to={`/ops/cases/${item.id}`}
                                className="truncate font-semibold text-slate-900 hover:text-blue-700"
                                title={item.candidateName}
                              >
                                {item.candidateName}
                              </Link>
                              {item.experienceLevel === "FRESHER" ? (
                                <span className="shrink-0 rounded-full bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-inset ring-sky-200">
                                  Fresher
                                </span>
                              ) : null}
                            </p>
                            <a
                              href={`mailto:${item.candidateEmail}`}
                              className="block truncate text-xs text-blue-700 hover:underline"
                              title={item.candidateEmail}
                            >
                              {item.candidateEmail}
                            </a>
                            <p className="truncate font-mono text-[11px] text-slate-400" title={item.candidateId}>
                              {item.candidateId}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <p className="truncate font-medium text-slate-800" title={item.position ?? undefined}>
                          {item.position ?? "—"}
                        </p>
                        {item.company ? (
                          <p className="truncate text-xs text-slate-500" title={item.company}>
                            {item.company}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-3 py-3">
                        <span title={item.status.replace(/_/g, " ").toLowerCase()}>
                          <StatusBadge tone={statusTone[item.status] ?? "neutral"}>
                            {statusLabel[item.status] ?? item.status.replace(/_/g, " ").toLowerCase()}
                          </StatusBadge>
                        </span>
                        {item.assignedVerifierName ? (
                          <p className="mt-1 truncate text-xs text-slate-600" title={`Verifier: ${item.assignedVerifierName}`}>
                            Verifier: {item.assignedVerifierName}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-3 py-3 text-right">
                        {item.score === null ? (
                          <span className="text-slate-300">—</span>
                        ) : (
                          <span className="font-semibold tabular-nums text-slate-900">{item.score.toFixed(1)}%</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-2">
                          <GradientBar
                            percent={docs}
                            accent={docs >= 100 ? "emerald" : docs >= 50 ? "blue" : "amber"}
                            className="h-1.5 flex-1"
                          />
                          <span className="w-9 text-right text-xs font-semibold tabular-nums text-slate-700">{docs}%</span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right">
                        <button
                          type="button"
                          className={`btn-sm ${
                            item.disabled
                              ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200 hover:bg-emerald-100"
                              : "bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-rose-50 hover:text-rose-700 hover:ring-rose-200"
                          }`}
                          disabled={disableCase.isPending}
                          onClick={() => {
                            setConfirmCaseId(item.id);
                            setConfirmAction(item.disabled ? "enable" : "disable");
                          }}
                        >
                          {item.disabled ? "Enable" : "Disable"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <nav
            className="flex items-center justify-between gap-2 text-sm text-ink-600"
            aria-label="Pagination"
          >
            <button
              type="button"
              className="btn-secondary"
              disabled={page <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              Previous
            </button>
            <span className="text-center text-xs sm:text-sm">
              Page {(cases.data?.meta.page ?? page)} of {(cases.data?.meta.totalPages ?? 1)}
              <span className="hidden sm:inline"> · {(cases.data?.meta.total ?? 0)} case(s)</span>
            </span>
            <button
              type="button"
              className="btn-secondary"
              disabled={page >= (cases.data?.meta.totalPages ?? 1)}
              onClick={() => setPage((current) => current + 1)}
            >
              Next
            </button>
          </nav>
        </>
      )}
      {confirmCaseId && (
        <ConfirmDialog
          isOpen={true}
          title={confirmAction === "disable" ? "Disable this case?" : "Enable this case?"}
          message={
            confirmAction === "disable"
              ? "This will exclude the case from the active verification queue. It will appear in case history instead."
              : "This will return the case to the active verification queue."
          }
          actionLabel={confirmAction === "disable" ? "Disable case" : "Enable case"}
          actionTone="danger"
          onClose={() => setConfirmCaseId(null)}
          onConfirm={async () => {
            const target = itemById(cases.data?.data, confirmCaseId);
            if (target) {
              await disableCase.mutateAsync({ id: target.id, disabled: confirmAction === "disable" });
            }
          }}
        />
      )}
    </div>
  );
}

function itemById(casesData: CaseListItem[] | undefined, id: string): { id: string; disabled: boolean } | undefined {
  return (casesData ?? []).find((c: CaseListItem) => c.id === id);
}

function ConfirmDialog({
  isOpen,
  title,
  message,
  actionLabel,
  actionTone = "danger",
  onClose,
  onConfirm,
}: {
  isOpen: boolean;
  title: string;
  message: string;
  actionLabel: string;
  actionTone?: "danger" | "warning" | "primary";
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const toneClasses = {
    danger: "btn-danger",
    warning: "btn-secondary",
    primary: "btn-primary",
  };

  const handleConfirm = async () => {
    setConfirming(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "An error occurred.");
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl ring-1 ring-slate-200 sm:p-6">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-1 h-5 w-5 flex-shrink-0 text-amber-600" aria-hidden="true" />
          <div>
            <h3 id="confirm-title" className="text-lg font-semibold text-ink-900">
              {title}
            </h3>
            <p className="mt-1 text-sm text-ink-600">{message}</p>
          </div>
        </div>

        {error && <InlineError message={error} />}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn-secondary" disabled={confirming} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={toneClasses[actionTone]} disabled={confirming} onClick={handleConfirm}>
            {confirming ? "Processing…" : actionLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
