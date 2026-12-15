import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ChevronDown, Save, Settings, SlidersHorizontal, Gauge, LogIn, Send, ShieldCheck, LifeBuoy, Link2, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiError, request } from "../../lib/api";
import { useAuth } from "../../lib/auth-context";
import { ErrorState, LoadingBlock } from "../../components/States";
import { IconChip, PageHero, SectionHeading, type Accent } from "../../components/StaffUI";

const SECTION_LOOK: Record<string, { icon: LucideIcon; accent: Accent }> = {
  "Sign-up and sign-in": { icon: LogIn, accent: "blue" },
  "Candidate submission": { icon: Send, accent: "violet" },
  Verification: { icon: ShieldCheck, accent: "emerald" },
  "Help for candidates": { icon: LifeBuoy, accent: "sky" },
  Advanced: { icon: SlidersHorizontal, accent: "slate" },
};

interface ConfigRow {
  key: string;
  value: string;
  valueType: string;
  category: string;
  description: string | null;
  isSecret: boolean;
}

interface ScoringConfig {
  id: string;
  version: number;
  name: string;
  threshold: number;
  status: string;
  isApproved: boolean;
  notes: string | null;
  components: { checkTypeCodes: string[]; label: string; weight: number }[];
}

type Control =
  | { kind: "toggle" }
  | { kind: "select"; options: { value: string; label: string }[] }
  | { kind: "email"; placeholder?: string }
  | { kind: "text"; mono?: boolean };

interface SettingInfo {
  key: string;
  title: string;
  help: string;
  control: Control;
  warning?: string;
}

/**
 * The settings the application actually reads, in plain language. Keys in the
 * database that nothing uses yet are deliberately not shown: changing them
 * would have no effect and only mislead.
 */
const SECTIONS: { title: string; description: string; settings: SettingInfo[]; advanced?: boolean }[] = [
  {
    title: "Sign-up and sign-in",
    description: "How new accounts confirm their email address.",
    settings: [
      {
        key: "email_verification.enabled",
        title: "Candidates must confirm their email",
        help: "New candidates receive a 6-digit code by email and must enter it before they can sign in. Turn this off only if email sending is not working.",
        control: { kind: "toggle" },
      },
      {
        key: "email_verification.token_ttl_minutes",
        title: "How long the email code stays valid",
        help: "After this time the code expires and the candidate has to ask for a new one.",
        control: {
          kind: "select",
          options: [
            { value: "15", label: "15 minutes" },
            { value: "30", label: "30 minutes" },
            { value: "60", label: "1 hour" },
            { value: "180", label: "3 hours" },
            { value: "360", label: "6 hours" },
            { value: "720", label: "12 hours" },
            { value: "1440", label: "24 hours" },
          ],
        },
      },
      {
        key: "auth.admin_requires_verification",
        title: "Staff must also confirm their email",
        help: "When off, HR, verifier and admin accounts created here can sign in straight away.",
        control: { kind: "toggle" },
      },
    ],
  },
  {
    title: "Candidate submission",
    description: "What a candidate has to do before submitting.",
    settings: [
      {
        key: "submission.require_consent",
        title: "Candidates must accept the consent before submitting",
        help: "Recommended. The candidate agrees to the background check before their case is sent for verification.",
        control: { kind: "toggle" },
      },
    ],
  },
  {
    title: "Verification",
    description: "Rules for the people who check and decide cases.",
    settings: [
      {
        key: "review.allow_self_review",
        title: "Allow a reviewer to decide cases they checked themselves",
        help: "Usually off, so the person who records the checks is not the same person who gives the final decision.",
        control: { kind: "toggle" },
      },
    ],
  },
  {
    title: "Help for candidates",
    description: "Contact details shown to candidates.",
    settings: [
      {
        key: "support.contact_email",
        title: "Support email",
        help: "Shown to a candidate whose Candidate ID is already registered, so they know whom to contact. Leave empty to hide it.",
        control: { kind: "email", placeholder: "hr@yourcompany.com" },
      },
    ],
  },
  {
    title: "Advanced",
    description: "Change these only if you know exactly what they do.",
    advanced: true,
    settings: [
      {
        key: "candidate_id.pattern",
        title: "Candidate ID format rule",
        help: "The rule a Candidate ID must follow at sign-up. The current rule accepts 3 to 64 letters, digits, dots, dashes and underscores, such as CIQ-2026-000001.",
        warning: "A wrong rule stops candidates from signing up. Ask your developer before changing it.",
        control: { kind: "text", mono: true },
      },
    ],
  },
];

export function AdminConfigPage() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isSuperAdmin = Boolean(user?.roles.includes("SUPER_ADMINISTRATOR"));

  const config = useQuery({
    queryKey: ["admin", "config"],
    queryFn: () => request<ConfigRow[]>("/admin/config"),
  });

  const scoring = useQuery({
    queryKey: ["admin", "scoring-configs"],
    queryFn: () => request<ScoringConfig[]>("/admin/scoring-configs"),
  });

  const approve = useMutation({
    mutationFn: (id: string) => request(`/admin/scoring-configs/${id}/approve`, { method: "POST", body: {} }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "scoring-configs"] });
    },
  });

  const activate = useMutation({
    mutationFn: (id: string) => request(`/admin/scoring-configs/${id}/activate`, { method: "POST", body: {} }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "scoring-configs"] });
    },
  });

  if (config.isLoading) return <LoadingBlock label="Loading settings" />;
  if (config.isError) {
    return (
      <ErrorState
        title="We could not load the settings"
        message={config.error instanceof Error ? config.error.message : undefined}
        onRetry={() => void config.refetch()}
      />
    );
  }

  const byKey = new Map((config.data ?? []).map((row) => [row.key, row]));
  const scoringError = approve.error ?? activate.error;

  return (
    <div className="space-y-6">
      <PageHero
        icon={Settings}
        accent="slate"
        eyebrow="Administration"
        title="Settings"
        description="Changes take effect within a minute. Every change is recorded in the audit trail with your name."
      />

      {isSuperAdmin ? (
        <Link
          to="/admin/integrations"
          className="card flex items-center justify-between gap-3 p-5 transition hover:ring-2 hover:ring-blue-200 sm:p-6"
        >
          <span className="flex items-start gap-3">
            <IconChip icon={Link2} accent="violet" size="sm" />
            <span>
              <span className="block text-base font-semibold text-ink-900">COSMO HR integration</span>
              <span className="block text-sm text-ink-500">Integration keys, the webhook and failed event deliveries.</span>
            </span>
          </span>
          <ChevronDown className="h-5 w-5 shrink-0 -rotate-90 text-ink-400" aria-hidden="true" />
        </Link>
      ) : null}

      {SECTIONS.map((section) => {
        const settings = section.settings.filter((setting) => byKey.has(setting.key));
        if (settings.length === 0) return null;
        const body = (
          <div className="divide-y divide-ink-100">
            {settings.map((setting) => (
              <SettingRow key={setting.key} info={setting} row={byKey.get(setting.key)!} />
            ))}
          </div>
        );

        if (section.advanced) {
          return (
            <details key={section.title} className="card group p-5 sm:p-6">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
                <span className="flex items-start gap-3">
                <IconChip icon={(SECTION_LOOK[section.title] ?? SECTION_LOOK.Advanced!).icon} accent={(SECTION_LOOK[section.title] ?? SECTION_LOOK.Advanced!).accent} size="sm" />
                <span>
                  <span className="block text-base font-semibold text-ink-900">{section.title}</span>
                  <span className="block text-sm text-ink-500">{section.description}</span>
                </span>
                </span>
                <ChevronDown className="h-5 w-5 shrink-0 text-ink-400 transition group-open:rotate-180" aria-hidden="true" />
              </summary>
              <div className="mt-4">{body}</div>
            </details>
          );
        }

        return (
          <section key={section.title} className="card p-5 sm:p-6">
            <SectionHeading
              icon={(SECTION_LOOK[section.title] ?? SECTION_LOOK.Advanced!).icon}
              accent={(SECTION_LOOK[section.title] ?? SECTION_LOOK.Advanced!).accent}
              title={section.title}
              description={section.description}
            />
            <div className="mt-2">{body}</div>
          </section>
        );
      })}

      <section className="card p-5 sm:p-6">
        <SectionHeading
          icon={Gauge}
          accent="amber"
          title="Scoring rules"
          description="How a case's score is worked out, and the pass mark it needs. A rule must be approved, then made active, before it is used. The weights are examples until your organisation confirms them."
        />

        {scoringError ? (
          <p className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert">
            {scoringError instanceof ApiError ? scoringError.message : "That change could not be saved."}
          </p>
        ) : null}

        {scoring.isLoading ? (
          <div className="mt-4">
            <LoadingBlock label="Loading scoring rules" />
          </div>
        ) : (
          <ul className="mt-4 space-y-3">
            {(scoring.data ?? []).map((entry) => (
              <li key={entry.id} className="rounded-xl border border-ink-200 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-ink-900">
                      {entry.name} <span className="font-normal text-ink-500">(version {entry.version})</span>
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                      <StatusBadge status={entry.status} />
                      <span
                        className={`rounded-full px-2 py-0.5 font-medium ${
                          entry.isApproved ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {entry.isApproved ? "Approved" : "Waiting for approval"}
                      </span>
                      <span className="text-ink-600">
                        Pass mark: <strong className="text-ink-900">{entry.threshold}%</strong>
                      </span>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    {!entry.isApproved ? (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={approve.isPending}
                        onClick={() => approve.mutate(entry.id)}
                      >
                        Approve
                      </button>
                    ) : null}
                    {entry.isApproved && entry.status !== "ACTIVE" ? (
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={activate.isPending}
                        onClick={() => activate.mutate(entry.id)}
                      >
                        Make active
                      </button>
                    ) : null}
                  </div>
                </div>

                <p className="mt-4 text-xs font-semibold text-ink-500">What counts towards the score</p>
                <ul className="mt-2 space-y-2">
                  {entry.components.map((component) => (
                    <li key={component.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[14rem_minmax(0,1fr)_3rem]">
                      <span className="truncate text-ink-700">{component.label}</span>
                      <span className="order-3 col-span-2 h-2 overflow-hidden rounded-full bg-ink-100 sm:order-none sm:col-span-1">
                        <span
                          className="block h-full rounded-full bg-gradient-to-r from-blue-600 to-sky-500"
                          style={{ width: `${Math.min(100, Math.max(0, component.weight))}%` }}
                        />
                      </span>
                      <span className="text-right font-medium text-ink-900">{component.weight}%</span>
                    </li>
                  ))}
                </ul>
                {entry.notes ? <p className="mt-3 text-xs text-ink-500">{entry.notes}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const label = status === "ACTIVE" ? "In use" : status === "DRAFT" ? "Draft" : status === "RETIRED" ? "No longer used" : status.toLowerCase();
  const tone = status === "ACTIVE" ? "bg-blue-50 text-blue-700" : "bg-ink-100 text-ink-600";
  return <span className={`rounded-full px-2 py-0.5 font-medium ${tone}`}>{label}</span>;
}

function SettingRow({ info, row }: { info: SettingInfo; row: ConfigRow }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(row.value);
  const [saved, setSaved] = useState(false);
  const id = `setting-${row.key}`;

  const save = useMutation({
    mutationFn: (value: string) =>
      request(`/admin/config/${encodeURIComponent(row.key)}`, {
        method: "PATCH",
        body: { value, reason: `Changed "${info.title}" in Settings` },
      }),
    onSuccess: async () => {
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: ["admin", "config"] });
    },
    onError: () => setSaved(false),
  });

  const commit = (value: string) => {
    setSaved(false);
    save.mutate(value);
  };

  const error = save.error ? (save.error instanceof ApiError ? save.error.message : "This setting could not be saved.") : null;
  const isOn = row.value === "true";
  const control = info.control;

  // Keep an unexpected stored value visible instead of silently showing another option.
  const selectOptions =
    control.kind === "select" && !control.options.some((option) => option.value === row.value)
      ? [...control.options, { value: row.value, label: `${row.value} minutes` }]
      : control.kind === "select"
        ? control.options
        : [];

  return (
    <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="min-w-0 sm:max-w-xl">
        <label htmlFor={id} className="text-sm font-semibold text-ink-900">
          {info.title}
        </label>
        <p className="mt-0.5 text-sm text-ink-500">{info.help}</p>
        {info.warning ? (
          <p className="mt-2 flex items-start gap-1.5 text-xs font-medium text-amber-700">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {info.warning}
          </p>
        ) : null}
        {error ? (
          <p className="mt-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
        {saved && !save.isPending ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700" role="status">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Saved
          </span>
        ) : null}

        {control.kind === "toggle" ? (
          <button
            id={id}
            type="button"
            role="switch"
            aria-checked={isOn}
            disabled={save.isPending || row.isSecret}
            onClick={() => commit(isOn ? "false" : "true")}
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:opacity-60 ${
              isOn ? "bg-blue-600" : "bg-ink-300"
            }`}
          >
            <span className="sr-only">{isOn ? "On" : "Off"}</span>
            <span
              className={`inline-block h-5 w-5 rounded-full bg-white shadow transition ${isOn ? "translate-x-6" : "translate-x-1"}`}
              aria-hidden="true"
            />
          </button>
        ) : null}
        {control.kind === "toggle" ? (
          <span className={`w-7 text-sm font-medium ${isOn ? "text-blue-700" : "text-ink-500"}`} aria-hidden="true">
            {isOn ? "On" : "Off"}
          </span>
        ) : null}

        {control.kind === "select" ? (
          <select
            id={id}
            className="input w-44"
            value={row.value}
            disabled={save.isPending || row.isSecret}
            onChange={(event) => commit(event.target.value)}
          >
            {selectOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : null}

        {control.kind === "email" || control.kind === "text" ? (
          <form
            className="flex w-full flex-wrap items-center gap-2 sm:w-auto"
            onSubmit={(event) => {
              event.preventDefault();
              commit(draft.trim());
            }}
          >
            <input
              id={id}
              type={control.kind === "email" ? "email" : "text"}
              className={`input min-w-0 flex-1 sm:w-72 ${control.kind === "text" && control.mono ? "font-mono text-xs" : ""}`}
              value={draft}
              placeholder={control.kind === "email" ? control.placeholder : undefined}
              disabled={row.isSecret}
              onChange={(event) => {
                setDraft(event.target.value);
                setSaved(false);
              }}
            />
            <button type="submit" className="btn-secondary" disabled={save.isPending || row.isSecret || draft.trim() === row.value}>
              <Save className="h-4 w-4" aria-hidden="true" />
              Save
            </button>
          </form>
        ) : null}
      </div>
    </div>
  );
}
