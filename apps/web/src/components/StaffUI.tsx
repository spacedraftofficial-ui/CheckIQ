import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, type LucideIcon } from "lucide-react";

/**
 * Shared look for the operations and admin pages, matching the candidate
 * portal: gradient hero header, coloured stat tiles and icon section headings.
 */

export type Accent = "blue" | "violet" | "amber" | "emerald" | "rose" | "sky" | "slate" | "teal";

const ACCENTS: Record<Accent, { icon: string; bar: string; glow: string; soft: string }> = {
  blue: { icon: "from-blue-500 to-indigo-500 shadow-blue-500/25", bar: "from-blue-500 to-indigo-500", glow: "hover:shadow-blue-100", soft: "bg-blue-50 text-blue-700 ring-blue-100" },
  violet: { icon: "from-violet-500 to-fuchsia-500 shadow-violet-500/25", bar: "from-violet-500 to-fuchsia-500", glow: "hover:shadow-violet-100", soft: "bg-violet-50 text-violet-700 ring-violet-100" },
  amber: { icon: "from-amber-400 to-orange-500 shadow-orange-500/25", bar: "from-amber-400 to-orange-500", glow: "hover:shadow-orange-100", soft: "bg-amber-50 text-amber-800 ring-amber-100" },
  emerald: { icon: "from-emerald-400 to-teal-500 shadow-emerald-500/25", bar: "from-emerald-400 to-teal-500", glow: "hover:shadow-emerald-100", soft: "bg-emerald-50 text-emerald-700 ring-emerald-100" },
  rose: { icon: "from-rose-500 to-pink-500 shadow-rose-500/25", bar: "from-rose-500 to-pink-500", glow: "hover:shadow-rose-100", soft: "bg-rose-50 text-rose-700 ring-rose-100" },
  sky: { icon: "from-sky-400 to-cyan-500 shadow-sky-500/25", bar: "from-sky-400 to-cyan-500", glow: "hover:shadow-sky-100", soft: "bg-sky-50 text-sky-700 ring-sky-100" },
  teal: { icon: "from-teal-400 to-emerald-600 shadow-teal-500/25", bar: "from-teal-400 to-emerald-600", glow: "hover:shadow-teal-100", soft: "bg-teal-50 text-teal-700 ring-teal-100" },
  slate: { icon: "from-slate-500 to-slate-700 shadow-slate-500/25", bar: "from-slate-400 to-slate-600", glow: "hover:shadow-slate-200", soft: "bg-slate-100 text-slate-700 ring-slate-200" },
};

/** Rounded gradient square holding an icon. */
export function IconChip({ icon: Icon, accent = "blue", size = "md" }: { icon: LucideIcon; accent?: Accent; size?: "sm" | "md" | "lg" }) {
  const box = size === "sm" ? "h-8 w-8 rounded-xl" : size === "lg" ? "h-14 w-14 rounded-2xl" : "h-11 w-11 rounded-2xl";
  const glyph = size === "sm" ? "h-4 w-4" : size === "lg" ? "h-6 w-6" : "h-5 w-5";
  return (
    <span className={`flex shrink-0 items-center justify-center bg-gradient-to-br text-white shadow-md ${box} ${ACCENTS[accent].icon}`}>
      <Icon className={glyph} aria-hidden="true" />
    </span>
  );
}

/** The gradient page header used at the top of every staff page. */
export function PageHero({
  icon,
  accent = "blue",
  eyebrow,
  title,
  description,
  back,
  actions,
  children,
}: {
  icon: LucideIcon;
  accent?: Accent;
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  back?: { to: string; label: string };
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="relative isolate overflow-hidden rounded-3xl bg-gradient-to-br from-blue-50 via-white to-violet-50 px-4 py-5 shadow-sm ring-1 ring-blue-100 sm:px-8 sm:py-8">
      <div className="absolute -right-16 -top-24 -z-10 h-64 w-64 rounded-full bg-blue-200/50 blur-3xl" aria-hidden="true" />
      <div className="absolute -bottom-24 left-1/4 -z-10 h-56 w-56 rounded-full bg-violet-200/50 blur-3xl" aria-hidden="true" />
      {back ? (
        <Link
          to={back.to}
          className="mb-4 inline-flex items-center gap-1.5 rounded-full bg-white/80 px-3 py-1 text-xs font-semibold text-blue-700 shadow-sm ring-1 ring-inset ring-blue-100 transition hover:bg-white hover:text-blue-800"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          {back.label}
        </Link>
      ) : null}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-start gap-3 sm:gap-4">
          <span className="sm:hidden">
            <IconChip icon={icon} accent={accent} size="md" />
          </span>
          <span className="hidden sm:block">
            <IconChip icon={icon} accent={accent} size="lg" />
          </span>
          <div className="min-w-0">
            {eyebrow ? (
              <p className="text-xs font-semibold uppercase tracking-wider text-blue-600">{eyebrow}</p>
            ) : null}
            <h1 className="mt-0.5 break-words text-xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">{title}</h1>
            {description ? <div className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">{description}</div> : null}
            {children ? <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div> : null}
          </div>
        </div>
        {actions ? (
          <div className="flex flex-wrap items-center gap-2 max-sm:[&>a]:flex-1 max-sm:[&>button]:flex-1 lg:justify-end">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}

/** White pill used for IDs and small facts inside a hero. */
export function HeroPill({ label, value, mono = false }: { label?: string; value: ReactNode; mono?: boolean }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs text-slate-500 shadow-sm ring-1 ring-inset ring-slate-200">
      {label ? <span>{label}</span> : null}
      <span className={`break-all font-semibold text-slate-900 ${mono ? "font-mono" : ""}`}>{value}</span>
    </span>
  );
}

/** Coloured number tile; clickable when onClick is given. */
export function StatTile({
  icon,
  accent,
  label,
  value,
  active = false,
  onClick,
}: {
  icon: LucideIcon;
  accent: Accent;
  label: string;
  value: ReactNode;
  active?: boolean;
  onClick?: () => void;
}) {
  const a = ACCENTS[accent];
  const body = (
    <>
      <div className={`h-1.5 bg-gradient-to-r ${a.bar}`} aria-hidden="true" />
      <div className="flex items-start justify-between gap-2 p-3 sm:items-center sm:gap-3 sm:p-4">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold leading-snug text-slate-500 sm:text-xs">{label}</p>
          <p className="mt-1 text-xl font-extrabold tabular-nums tracking-tight text-slate-900 sm:text-3xl">{value}</p>
        </div>
        <span className="hidden sm:block">
          <IconChip icon={icon} accent={accent} />
        </span>
        <span className="sm:hidden">
          <IconChip icon={icon} accent={accent} size="sm" />
        </span>
      </div>
    </>
  );
  const shell = `overflow-hidden rounded-2xl bg-white text-left shadow-sm ring-1 transition hover:-translate-y-0.5 hover:shadow-lg ${a.glow} ${
    active ? "ring-2 ring-blue-500" : "ring-slate-200"
  }`;
  return onClick ? (
    <button type="button" onClick={onClick} className={`${shell} focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500`} aria-pressed={active}>
      {body}
    </button>
  ) : (
    <div className={shell}>{body}</div>
  );
}

/** Heading for a card section, with a small coloured icon. */
export function SectionHeading({
  icon,
  accent = "blue",
  title,
  description,
  actions,
}: {
  icon: LucideIcon;
  accent?: Accent;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <IconChip icon={icon} accent={accent} size="sm" />
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900">{title}</h2>
          {description ? <p className="mt-0.5 text-sm text-slate-500">{description}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Gradient progress bar. */
export function GradientBar({ percent, accent = "blue", className = "h-2" }: { percent: number; accent?: Accent; className?: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div className={`w-full overflow-hidden rounded-full bg-slate-100 ${className}`} aria-hidden="true">
      <div className={`h-full rounded-full bg-gradient-to-r ${ACCENTS[accent].bar} transition-all duration-700 ease-out`} style={{ width: `${clamped}%` }} />
    </div>
  );
}

/** Round avatar with the person's first initial. */
export function Initial({ name, accent = "blue" }: { name: string; accent?: Accent }) {
  return (
    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-sm font-bold text-white shadow-sm ring-2 ring-white ${ACCENTS[accent].icon}`} aria-hidden="true">
      {(name.trim().charAt(0) || "?").toUpperCase()}
    </span>
  );
}

/** Pick a stable accent for a name, so each person keeps their colour. */
export function accentFor(seed: string): Accent {
  const list: Accent[] = ["blue", "violet", "emerald", "amber", "rose", "sky", "teal"];
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return list[hash % list.length] ?? "blue";
}

/** Two-option segmented control. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex w-full rounded-2xl bg-white p-1 shadow-sm ring-1 ring-slate-200 sm:inline-flex sm:w-auto">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(option.value)}
            className={`flex-1 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-semibold transition sm:flex-none ${
              selected
                ? "bg-gradient-to-r from-blue-600 to-violet-500 text-white shadow-md shadow-blue-500/25"
                : "text-slate-600 hover:bg-slate-50 hover:text-blue-700"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
