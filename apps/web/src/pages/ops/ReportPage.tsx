import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Award, CalendarClock, FileBarChart, ListChecks, Printer, UserRound } from "lucide-react";
import type { BgvReport } from "@checkiq/contracts";
import { request } from "../../lib/api";
import { ErrorState, LoadingBlock, StatusBadge } from "../../components/States";
import { HeroPill, PageHero, SectionHeading } from "../../components/StaffUI";

/**
 * The internal BGV report.
 *
 * It shows the verification results, the score with its configuration version
 * and the people involved. It contains no more personal data than the report's
 * purpose requires, and it is never available to a candidate.
 */
export function ReportPage() {
  const { caseId } = useParams<{ caseId: string }>();

  const query = useQuery({
    queryKey: ["ops", "case", caseId, "report"],
    queryFn: () => request<BgvReport>(`/cases/${caseId}/report`),
    enabled: Boolean(caseId),
  });

  if (query.isLoading) return <LoadingBlock label="Building the report" />;
  if (query.isError) {
    return (
      <ErrorState
        title="We could not build the report"
        message={query.error instanceof Error ? query.error.message : undefined}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const report = query.data;
  if (!report) return <LoadingBlock label="Building the report" />;

  return (
    <div className="space-y-6">
      <PageHero
        icon={FileBarChart}
        accent="blue"
        back={{ to: `/ops/cases/${caseId}`, label: "Back to the case" }}
        eyebrow="Report"
        title="Background verification report"
        description={`Generated ${new Date(report.generatedAt).toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        })}`}
        actions={
          <button type="button" className="btn-secondary" onClick={() => window.print()}>
            <Printer className="h-4 w-4" aria-hidden="true" />
            Print
          </button>
        }
      >
        <HeroPill label="Report" value={report.reportNumber} mono />
        <HeroPill label="Case" value={report.caseNumber} mono />
      </PageHero>

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={UserRound} accent="sky" title="Candidate" />
        <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Candidate ID" value={report.candidateId} mono />
          <Field label="Name" value={report.candidateName} />
          <Field label="Position" value={report.position ?? "—"} />
          <Field label="Company" value={report.company ?? "—"} />
          <Field label="Department" value={report.department ?? "—"} />
          <Field label="Package" value={report.packageName} />
        </dl>
      </section>

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={CalendarClock} accent="violet" title="Timeline" />
        <dl className="mt-4 grid gap-4 sm:grid-cols-3">
          <Field label="Initiated" value={formatDate(report.initiatedAt)} />
          <Field label="Submitted" value={formatDate(report.submittedAt)} />
          <Field label="Completed" value={formatDate(report.completedAt)} />
        </dl>
      </section>

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={ListChecks} accent="blue" title="Verification results" />
        {report.verificationResults.length === 0 ? (
          <p className="mt-3 text-sm text-ink-500">No verification results have been recorded.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <caption className="sr-only">Individual verification results</caption>
              <thead className="border-b border-slate-200 bg-gradient-to-r from-blue-50/80 via-white to-violet-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="w-[28%] px-3 py-2">Check</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2">Status</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2">Outcome</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2">Verifier</th>
                  <th scope="col" className="w-[30%] px-3 py-2">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.verificationResults.map((result) => (
                  <tr key={`${result.checkTypeCode}-${result.label}`}>
                    <td className="px-3 py-2 font-medium text-ink-900">{result.label}</td>
                    <td className="px-3 py-2">
                      <StatusBadge
                        tone={
                          result.status === "VERIFIED"
                            ? "success"
                            : result.status === "DISCREPANCY_FOUND" || result.status === "REJECTED"
                              ? "danger"
                              : "neutral"
                        }
                      >
                        {result.status.replace(/_/g, " ").toLowerCase()}
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-2 text-ink-700">{result.outcomeCode ?? "—"}</td>
                    <td className="px-3 py-2 text-ink-700">{result.verifierName ?? "—"}</td>
                    <td className="px-3 py-2 text-ink-600">{result.remarks ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {report.discrepancies.length > 0 ? (
        <section className="card border-amber-300 bg-amber-50 p-5 sm:p-6">
          <SectionHeading icon={AlertTriangle} accent="amber" title="Discrepancies" />
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-amber-900">
            {report.discrepancies.map((discrepancy) => (
              <li key={discrepancy}>{discrepancy}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={Award} accent="emerald" title="Outcome" />
        <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field
            label="Final score"
            value={report.finalScore === null ? "Not scored" : `${report.finalScore.toFixed(2)}%`}
          />
          <Field
            label="Scoring configuration"
            value={
              report.scoringConfigVersion === null ? "—" : `Version ${report.scoringConfigVersion}`
            }
          />
          <Field label="Eligibility" value={report.eligibilityResult ?? "Pending"} />
          <Field label="Verifier" value={report.verifierName ?? "—"} />
          <Field label="Reviewer" value={report.reviewerName ?? "—"} />
          <Field label="Approver" value={report.approverName ?? "—"} />
        </dl>
        {report.approvalTimestamp ? (
          <p className="mt-4 text-sm text-ink-600">
            Approved on {new Date(report.approvalTimestamp).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
            .
          </p>
        ) : null}
      </section>
    </div>
  );
}

function Field({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-ink-500">{label}</dt>
      <dd className={`mt-1 text-sm text-ink-900 ${mono ? "font-mono" : ""}`}>{value}</dd>
    </div>
  );
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
