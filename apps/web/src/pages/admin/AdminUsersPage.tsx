import { useState, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, NavLink } from "react-router-dom";
import { UserPlus, Search, History, X, ArrowLeft, AlertTriangle, Trash2, Users, UserCog } from "lucide-react";
import { ApiError, request, requestPage, toQueryString } from "../../lib/api";
import { useAuth } from "../../lib/auth-context";
import { EmptyState, ErrorState, InlineError, LoadingBlock, StatusBadge } from "../../components/States";
import { HeroPill, Initial, PageHero, accentFor } from "../../components/StaffUI";

interface AdminUser {
  id: string;
  email: string;
  fullName: string;
  isActive: boolean;
  deletedAt: string | null;
  isEmailVerified: boolean;
  roles: string[];
  lastLoginAt: string | null;
  createdAt: string;
}

const roleLabels: Record<string, string> = {
  CANDIDATE: "Candidate",
  BGV_EXECUTIVE: "BGV Executive",
  BGV_REVIEWER: "BGV Reviewer / Manager",
  HR_RECRUITMENT: "HR / Recruitment",
  ADMINISTRATOR: "Administrator",
  SUPER_ADMINISTRATOR: "Super Administrator",
};

/** Roles only a Super Administrator may grant or act on (enforced by the API). */
const PRIVILEGED_ROLES = new Set(["ADMINISTRATOR", "SUPER_ADMINISTRATOR"]);

const VERIFICATION_FILTERS = [
  { value: "", label: "All users" },
  { value: "verified", label: "Verified email" },
  { value: "unverified", label: "Unverified email" },
] as const;

const STATUS_FILTERS = [
  { value: "", label: "All statuses" },
  { value: "true", label: "Active" },
  { value: "false", label: "Disabled" },
] as const;

export type UserListType = "candidate" | "staff";

interface AdminUsersPageProps {
  showDeleted?: boolean;
  /** Which list to show. Ignored for the deleted-users history. */
  userType?: UserListType;
}

function UserTypeTabs() {
  const tabClass = ({ isActive }: { isActive: boolean }) =>
    `rounded-xl px-4 py-2 text-sm font-semibold transition ${
      isActive
        ? "bg-gradient-to-r from-blue-600 to-violet-500 text-white shadow-md shadow-blue-500/25"
        : "text-slate-600 hover:bg-slate-50 hover:text-blue-700"
    }`;
  return (
    <nav className="inline-flex gap-1 rounded-2xl bg-white p-1 shadow-sm ring-1 ring-slate-200" aria-label="User type">
      <NavLink to="/admin/users" end className={tabClass}>
        Candidates
      </NavLink>
      <NavLink to="/admin/users/staff" className={tabClass}>
        Staff &amp; admins
      </NavLink>
    </nav>
  );
}

export function AdminUsersPage({ showDeleted = false, userType = "candidate" }: AdminUsersPageProps) {
  const queryClient = useQueryClient();
  const { user: currentUser } = useAuth();
  const isSuperAdmin = Boolean(currentUser?.roles.includes("SUPER_ADMINISTRATOR"));
  const isStaffList = !showDeleted && userType === "staff";

  const [showForm, setShowForm] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [verificationFilter, setVerificationFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [confirmTarget, setConfirmTarget] = useState<AdminUser | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const pageSize = 50;

  const searchParams = useMemo(() => {
    const params: Record<string, unknown> = { page: page.toString(), pageSize: pageSize.toString() };
    if (search.trim()) params.search = search.trim();
    if (verificationFilter === "verified") params.isEmailVerified = "true";
    if (verificationFilter === "unverified") params.isEmailVerified = "false";
    if (statusFilter && !showDeleted) params.isActive = statusFilter;
    params.isDeleted = showDeleted ? "true" : "false";
    if (!showDeleted) params.userType = userType;
    return params;
  }, [page, search, verificationFilter, statusFilter, showDeleted, userType]);

  const users = useQuery({
    queryKey: ["admin", "users", searchParams],
    queryFn: () => requestPage<AdminUser>(`/admin/users${toQueryString(searchParams)}`),
    placeholderData: (previous) => previous,
  });

  const setActive = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      request(`/admin/users/${id}`, {
        method: "PATCH",
        body: { isActive, reason: isActive ? "Reactivated by an administrator" : "Deactivated by an administrator" },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    },
  });

  const verifyEmail = useMutation({
    mutationFn: ({ id }: { id: string }) => request(`/admin/users/${id}/verify-email`, { method: "POST" }),
    onMutate: () => setActionError(null),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    },
    onError: (caught) => {
      setActionError(caught instanceof ApiError ? caught.message : "The email address could not be verified.");
    },
  });

  const resetPage = () => setPage(1);

  const clearFilters = () => {
    setVerificationFilter("");
    setStatusFilter("");
    setSearch("");
    resetPage();
  };

  const hasActiveFilters = verificationFilter !== "" || statusFilter !== "" || search !== "";

  /** Mirrors the API rules so we do not offer an action that will be refused. */
  const canToggle = (target: AdminUser): boolean => {
    if (target.deletedAt) return false;
    if (target.id === currentUser?.id) return false;
    if (target.roles.some((role) => PRIVILEGED_ROLES.has(role)) && !isSuperAdmin) return false;
    return true;
  };

  const usersData = users.data;
  const total = usersData?.meta.total ?? 0;
  const totalPages = usersData?.meta.totalPages ?? 1;
  const noun = showDeleted ? "users" : userType === "staff" ? "staff accounts" : "candidates";

  const title = showDeleted ? "Deleted users" : "Users";
  const description = showDeleted
    ? "Users that were deleted from the system. These records are retained for audit purposes."
    : userType === "staff"
      ? "Staff and administrator accounts, their roles and their access to the platform."
      : "Candidate accounts registered on the platform.";

  return (
    <div className="space-y-6">
      <PageHero
        icon={showDeleted ? Trash2 : userType === "staff" ? UserCog : Users}
        accent={showDeleted ? "slate" : userType === "staff" ? "violet" : "blue"}
        eyebrow="Administration"
        title={title}
        description={description}
        actions={
        <>
          {showDeleted ? (
            <Link to="/admin/users" className="btn-secondary whitespace-nowrap">
              <ArrowLeft className="h-4 w-4" aria-hidden={true} />
              Back to users
            </Link>
          ) : (
            <>
              <Link to="/admin/users/history" className="btn-secondary whitespace-nowrap">
                <History className="h-4 w-4" aria-hidden={true} />
                History
              </Link>
              {isStaffList && (
                <button
                  type="button"
                  className="btn-primary whitespace-nowrap"
                  onClick={() => setShowForm(!showForm)}
                >
                  <UserPlus className="h-4 w-4" aria-hidden={true} />
                  {showForm ? "Cancel" : "Add a staff user"}
                </button>
              )}
            </>
          )}
        </>
        }
      >
        {usersData ? <HeroPill label={noun.charAt(0).toUpperCase() + noun.slice(1)} value={total} /> : null}
      </PageHero>

      {!showDeleted && <UserTypeTabs />}

      <div className="flex flex-col gap-4 sm:gap-3 sm:flex-row sm:items-center sm:justify-between">
        <form className="relative w-full sm:w-80" onSubmit={(event) => event.preventDefault()}>
          <input
            type="search"
            placeholder="Search by name or email..."
            className="input pl-10 w-full"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              resetPage();
            }}
            aria-label="Search users"
          />
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" aria-hidden={true} />
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <select
            className="input text-sm"
            value={verificationFilter}
            onChange={(e) => {
              setVerificationFilter(e.target.value);
              resetPage();
            }}
            aria-label="Filter by email verification"
          >
            {VERIFICATION_FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>

          {!showDeleted && (
            <select
              className="input text-sm"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                resetPage();
              }}
              aria-label="Filter by account status"
            >
              {STATUS_FILTERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          )}

          {hasActiveFilters && (
            <button type="button" className="btn-ghost text-sm" onClick={clearFilters} aria-label="Clear all filters">
              <X className="h-4 w-4" aria-hidden={true} />
              Clear
            </button>
          )}
        </div>

        {usersData && (
          <p className="text-sm text-ink-600 whitespace-nowrap">
            {total === 0
              ? `No ${noun}`
              : `Showing ${(page - 1) * pageSize + 1}-${Math.min(page * pageSize, total)} of ${total} ${noun}`}
          </p>
        )}
      </div>

      {showForm && isStaffList ? (
        <CreateUserForm
          canGrantPrivileged={isSuperAdmin}
          onCreated={async () => {
            setShowForm(false);
            await queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
          }}
        />
      ) : null}

      <InlineError message={actionError} />

      {users.isError && !usersData ? (
        <ErrorState
          title="We could not load the user list"
          message={users.error instanceof Error ? users.error.message : undefined}
          onRetry={() => void users.refetch()}
        />
      ) : !usersData ? (
        <LoadingBlock label="Loading users" />
      ) : usersData.data.length === 0 ? (
        <EmptyState title={`No ${noun} found`} description={hasActiveFilters ? "Try clearing the filters." : undefined} />
      ) : (
        <>
        {/* Phones, tablets and small laptops: one card per user */}
        <ul className="grid gap-3 sm:grid-cols-2 xl:hidden" aria-label={title}>
          {usersData.data.map((user) => (
            <li key={user.id} className="card p-4">
              <div className="flex items-start gap-3">
                <Initial name={user.fullName} accent={accentFor(user.id)} />
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/admin/users/${user.id}`}
                    className="block truncate font-semibold text-slate-900 hover:text-blue-700"
                  >
                    {user.fullName}
                    {user.id === currentUser?.id ? <span className="ml-1 text-xs font-normal text-slate-500">(you)</span> : null}
                  </Link>
                  <p className="truncate text-xs text-slate-500">{user.email}</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {user.deletedAt ? (
                  <StatusBadge tone="neutral">Deleted</StatusBadge>
                ) : (
                  <StatusBadge tone={user.isActive ? "success" : "danger"}>{user.isActive ? "Active" : "Disabled"}</StatusBadge>
                )}
                <StatusBadge tone={user.isEmailVerified ? "success" : "warning"}>
                  {user.isEmailVerified ? "Email verified" : "Email unverified"}
                </StatusBadge>
                {userType === "staff" || showDeleted
                  ? user.roles.map((role) => (
                      <StatusBadge key={role} tone="info">
                        {roleLabels[role] ?? role}
                      </StatusBadge>
                    ))
                  : null}
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Last sign-in:{" "}
                {user.lastLoginAt
                  ? new Date(user.lastLoginAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
                  : "never"}
              </p>
              <div className="mt-3 flex gap-2">
                <Link to={`/admin/users/${user.id}`} className="btn-secondary flex-1 py-2 text-xs">
                  View details
                </Link>
                {!user.isEmailVerified && !user.deletedAt ? (
                  <button
                    type="button"
                    className="btn-secondary py-2 text-xs"
                    disabled={verifyEmail.isPending}
                    onClick={() => verifyEmail.mutate({ id: user.id })}
                  >
                    Verify email
                  </button>
                ) : null}
                {!user.deletedAt && canToggle(user) ? (
                  <button
                    type="button"
                    className="btn-secondary py-2 text-xs"
                    disabled={setActive.isPending}
                    onClick={() => setConfirmTarget(user)}
                  >
                    {user.isActive ? "Disable" : "Enable"}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
        <div className="card hidden overflow-x-auto xl:block">
          <table className="w-full min-w-[52rem] table-fixed text-left text-sm">
            <caption className="sr-only">{title}</caption>
            <colgroup>
              <col />
              {userType === "staff" || showDeleted ? <col className="w-[12rem]" /> : null}
              <col className="w-[10rem]" />
              <col className="w-[7rem]" />
              <col className="w-[9.5rem]" />
              <col className="w-[6rem]" />
            </colgroup>
            <thead className="border-b border-slate-200 bg-gradient-to-r from-blue-50/80 via-white to-violet-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-3 py-3">User</th>
                {userType === "staff" || showDeleted ? (
                  <th scope="col" className="px-3 py-3">Roles</th>
                ) : null}
                <th scope="col" className="px-3 py-3">Email</th>
                <th scope="col" className="px-3 py-3">Account</th>
                <th scope="col" className="px-3 py-3">Last sign-in</th>
                <th scope="col" className="px-3 py-3 text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {usersData.data.map((user) => (
                <tr key={user.id} className="transition-colors hover:bg-blue-50/40">
                  <td className="px-3 py-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Initial name={user.fullName} accent={accentFor(user.id)} />
                      <div className="min-w-0">
                        <p className="flex min-w-0 items-center gap-1.5">
                          <Link
                            to={`/admin/users/${user.id}`}
                            className="truncate font-semibold text-slate-900 hover:text-blue-700 hover:underline"
                            title={user.fullName}
                          >
                            {user.fullName}
                          </Link>
                          {user.id === currentUser?.id && <span className="shrink-0 text-xs text-slate-500">(you)</span>}
                        </p>
                        <p className="truncate text-xs text-slate-500" title={user.email}>
                          {user.email}
                        </p>
                      </div>
                    </div>
                  </td>
                  {userType === "staff" || showDeleted ? (
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-1">
                        {user.roles.length === 0 ? (
                          <span className="text-xs text-ink-400">No active role</span>
                        ) : (
                          user.roles.map((role) => (
                            <StatusBadge key={role} tone="info">
                              {roleLabels[role] ?? role}
                            </StatusBadge>
                          ))
                        )}
                      </div>
                    </td>
                  ) : null}
                  <td className="px-3 py-3">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <StatusBadge tone={user.isEmailVerified ? "success" : "warning"}>
                        {user.isEmailVerified ? "Verified" : "Unverified"}
                      </StatusBadge>
                      {!user.isEmailVerified && !user.deletedAt && (
                        <button
                          type="button"
                          className="text-xs font-medium text-brand-700 hover:text-brand-800 underline underline-offset-2"
                          disabled={verifyEmail.isPending}
                          onClick={() => verifyEmail.mutate({ id: user.id })}
                        >
                          Verify now
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    {user.deletedAt ? (
                      <StatusBadge tone="neutral">Deleted</StatusBadge>
                    ) : (
                      <StatusBadge tone={user.isActive ? "success" : "danger"}>
                        {user.isActive ? "Active" : "Disabled"}
                      </StatusBadge>
                    )}
                  </td>
                  <td className="px-3 py-3 text-xs text-slate-500">
                    {user.lastLoginAt ? (
                      <>
                        <span className="block text-slate-700">
                          {new Date(user.lastLoginAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
                        </span>
                        {new Date(user.lastLoginAt).toLocaleTimeString(undefined, { timeStyle: "short" })}
                      </>
                    ) : (
                      <span className="italic text-slate-400">Never</span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right">
                    {user.deletedAt ? (
                      <span className="text-xs italic text-slate-400">Deleted</span>
                    ) : canToggle(user) ? (
                      <button
                        type="button"
                        className={`btn-sm ${
                          user.isActive
                            ? "bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-rose-50 hover:text-rose-700 hover:ring-rose-200"
                            : "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200 hover:bg-emerald-100"
                        }`}
                        disabled={setActive.isPending}
                        onClick={() => setConfirmTarget(user)}
                      >
                        {user.isActive ? "Disable" : "Enable"}
                      </button>
                    ) : (
                      <span className="text-xs text-ink-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      {totalPages > 1 && (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="text-sm text-ink-600">
            Page {page} of {totalPages}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-secondary"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {confirmTarget && (
        <ConfirmDialog
          isOpen={true}
          title={confirmTarget.isActive ? "Disable this user?" : "Enable this user?"}
          message={
            confirmTarget.isActive
              ? "This will immediately revoke all active sessions for this user. They will not be able to sign in until re-enabled."
              : "This will allow the user to sign in to their account."
          }
          actionLabel={confirmTarget.isActive ? "Disable user" : "Enable user"}
          actionTone="danger"
          onClose={() => setConfirmTarget(null)}
          onConfirm={async () => {
            await setActive.mutateAsync({ id: confirmTarget.id, isActive: !confirmTarget.isActive });
          }}
        />
      )}
    </div>
  );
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
      <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-1 h-5 w-5 flex-shrink-0 text-amber-600" aria-hidden={true} />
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

function CreateUserForm({
  onCreated,
  canGrantPrivileged,
}: {
  onCreated: () => Promise<void>;
  canGrantPrivileged: boolean;
}) {
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState("BGV_EXECUTIVE");
  const [temporaryPassword, setTemporaryPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      request("/admin/users", {
        method: "POST",
        body: { email, fullName, roles: [role], temporaryPassword },
      }),
    onSuccess: async () => {
      setError(null);
      setEmail("");
      setFullName("");
      setTemporaryPassword("");
      setRole("BGV_EXECUTIVE");
      await onCreated();
    },
    onError: (caught) => {
      setError(
        caught instanceof ApiError ? caught.message : "The user could not be created.",
      );
    },
  });

  const passwordValid = temporaryPassword.length >= 10;
  const canSubmit = email.length > 0 && fullName.length > 0 && passwordValid && !create.isPending;

  return (
    <form
      className="card space-y-4 p-5 sm:p-6"
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate();
      }}
    >
      <h2 className="text-base font-semibold text-ink-900">Create a staff account</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="new-fullName">
            Full name
          </label>
          <input
            id="new-fullName"
            className="input"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="new-email">
            Email address
          </label>
          <input
            id="new-email"
            type="email"
            className="input"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="new-role">
            Role
          </label>
          <select
            id="new-role"
            className="input"
            value={role}
            onChange={(event) => setRole(event.target.value)}
          >
            {Object.entries(roleLabels)
              .filter(([code]) => code !== "CANDIDATE")
              .filter(([code]) => canGrantPrivileged || !PRIVILEGED_ROLES.has(code))
              .map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="new-password">
            Temporary password
          </label>
          <input
            id="new-password"
            type="password"
            className="input"
            autoComplete="new-password"
            value={temporaryPassword}
            onChange={(event) => setTemporaryPassword(event.target.value)}
            required
            minLength={10}
          />
          <p className="hint">
            At least 10 characters with upper and lower case, a digit and a symbol. The user
            must change this on first sign-in.
          </p>
        </div>
      </div>
      <InlineError message={error} />
      <button type="submit" className="btn-primary" disabled={!canSubmit}>
        {create.isPending ? "Creating…" : "Create user"}
      </button>
    </form>
  );
}