import { useState } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, Mail, ShieldCheck, ToggleLeft, ToggleRight, KeyRound, UserRound, FolderOpen, ScrollText, IdCard, MailWarning } from "lucide-react";
import { ApiError, request } from "../../lib/api";
import { useAuth } from "../../lib/auth-context";
import { ErrorState, InlineError, LoadingBlock, StatusBadge } from "../../components/States";
import { PageHero, SectionHeading, accentFor } from "../../components/StaffUI";

interface UserDetail {
  id: string;
  email: string;
  candidateId: string | null;
  fullName: string;
  mobile: string;
  isActive: boolean;
  deletedAt: string | null;
  isEmailVerified: boolean;
  mustChangePassword: boolean;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
  roles: string[];
  revokedRoles: { code: string; revokedAt: string }[];
  associatedCases: {
    id: string;
    caseNumber: string;
    status: string;
    submittedAt: string | null;
    createdAt: string;
  }[];
  auditTrail: {
    id: string;
    action: string;
    actorId: string | null;
    actorName: string | null;
    actorRole: string | null;
    entityType: string;
    entityId: string | null;
    caseId: string | null;
    candidateId: string | null;
    previousValue: unknown;
    newValue: unknown;
    reason: string | null;
    ipAddress: string | null;
    requestId: string | null;
    createdAt: string;
  }[];
  profileValues: { fieldKey: string; valueText: string | null }[];
}

const roleLabels: Record<string, string> = {
  CANDIDATE: "Candidate",
  BGV_EXECUTIVE: "BGV Executive",
  BGV_REVIEWER: "BGV Reviewer / Manager",
  HR_RECRUITMENT: "HR / Recruitment",
  ADMINISTRATOR: "Administrator",
  SUPER_ADMINISTRATOR: "Super Administrator",
};

/** Roles only a Super Administrator may act on (enforced by the API). */
const PRIVILEGED_ROLES = new Set(["ADMINISTRATOR", "SUPER_ADMINISTRATOR"]);

export function UserDetailPage() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { user: currentUser } = useAuth();
  const isSuperAdmin = Boolean(currentUser?.roles.includes("SUPER_ADMINISTRATOR"));
  const [resetResult, setResetResult] = useState<{ temporaryPassword: string } | null>(null);
  const [showPermanentDelete, setShowPermanentDelete] = useState(false);
  const navigate = useNavigate();

  const user = useQuery({
    queryKey: ["admin", "user", id],
    queryFn: () => request<UserDetail>(`/admin/users/${id}`),
    enabled: Boolean(id),
  });

  const deactivate = useMutation({
    mutationFn: (isActive: boolean) =>
      request(`/admin/users/${id}`, {
        method: "PATCH",
        body: { isActive, reason: isActive ? "Reactivated" : "Deactivated" },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "user", id] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    },
  });

  const verifyEmail = useMutation({
    mutationFn: () => request(`/admin/users/${id}/verify-email`, { method: "POST" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "user", id] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    },
  });

  const deleteUser = useMutation({
    mutationFn: (reason: string | undefined) =>
      request(`/admin/users/${id}`, {
        method: "DELETE",
        body: { reason },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "user", id] });
    },
  });

  const resetPassword = useMutation({
    mutationFn: () =>
      request<{ userId: string; temporaryPassword: string }>(`/admin/users/${id}/reset-password`, {
        method: "POST",
      }),
    onSuccess: (result) => {
      setResetResult({ temporaryPassword: result.temporaryPassword });
      void queryClient.invalidateQueries({ queryKey: ["admin", "user", id] });
    },
  });

  if (!id) return <ErrorState title="No user ID provided" message="The user ID is missing from the URL." />;
  if (user.isLoading) return <LoadingBlock label="Loading user" />;
  if (user.isError) {
    return (
      <ErrorState
        title="We could not load this user"
        message={user.error instanceof Error ? user.error.message : undefined}
        onRetry={() => void user.refetch()}
      />
    );
  }

  const data = user.data;
  if (!data) return <LoadingBlock label="Loading user" />;

  const isStaffAccount = data.roles.some((role) => role !== "CANDIDATE");
  const backTo = data.deletedAt ? "/admin/users/history" : isStaffAccount ? "/admin/users/staff" : "/admin/users";
  const isSelf = data.id === currentUser?.id;
  const isPrivilegedTarget = data.roles.some((role) => PRIVILEGED_ROLES.has(role));
  // Mirrors the API: no self-service lockout, and only a Super Administrator
  // may act on administrator accounts.
  const canManage = !isSelf && (!isPrivilegedTarget || isSuperAdmin);
  const mutationError = [deactivate.error, deleteUser.error].find(
    (caught): caught is ApiError => caught instanceof ApiError,
  );

  return (
    <div className="space-y-6">
      <PageHero
        icon={UserRound}
        accent={accentFor(data.id)}
        back={{
          to: backTo,
          label: `Back to ${data.deletedAt ? "deleted users" : isStaffAccount ? "staff & admins" : "candidates"}`,
        }}
        eyebrow={isStaffAccount ? "Staff account" : "Candidate account"}
        title={data.fullName}
        description={<span className="break-all">{data.email}</span>}
        actions={
        <>
          {data.deletedAt ? (
            <StatusBadge tone="neutral">Deleted</StatusBadge>
          ) : (
            <StatusBadge tone={data.isActive ? "success" : "danger"}>
              {data.isActive ? "Active" : "Disabled"}
            </StatusBadge>
          )}
          {canManage && !data.deletedAt && (
          <button
            type="button"
            className={data.isActive ? "btn-warning" : "btn-secondary"}
            disabled={deactivate.isPending}
            onClick={() => {
              if (
                data.isActive &&
                !confirm("Disable this user? All of their active sessions are revoked immediately.")
              ) {
                return;
              }
              deactivate.mutate(!data.isActive);
            }}
          >
            {data.isActive ? (
              <>
                <ToggleLeft className="h-4 w-4" aria-hidden={true} />
                Disable
              </>
             ) : (
               <>
                 <ToggleRight className="h-4 w-4" aria-hidden={true} />
                 Activate
               </>
             )}
           </button>
          )}
            {canManage && !data.deletedAt && (
              <button
                type="button"
                className="btn-danger"
                disabled={deleteUser.isPending}
                onClick={() => {
                  const reason = window.prompt(
                    "Delete this user? Enter a reason (or leave blank):",
                    "",
                  );
                  if (reason === null) return;
                  void deleteUser.mutate(reason || undefined);
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden={true} />
                Delete
              </button>
            )}
            {canManage && !data.deletedAt && (
              <button
                type="button"
                className="btn-secondary"
                disabled={resetPassword.isPending}
                onClick={() => {
                  if (confirm("Reset this user's password? A temporary password will be generated and the user will be forced to change it on next sign-in.")) {
                    void resetPassword.mutate();
                  }
                }}
              >
                <KeyRound className="h-4 w-4" aria-hidden={true} />
                {resetPassword.isPending ? "Resetting…" : "Reset password"}
              </button>
            )}
            {isSuperAdmin && !isSelf && (
              <button
                type="button"
                className="btn-danger"
                onClick={() => setShowPermanentDelete(true)}
              >
                <Trash2 className="h-4 w-4" aria-hidden={true} />
                Delete permanently
              </button>
            )}
        </>
        }
      />

      {showPermanentDelete ? (
        <PermanentDeleteDialog
          userId={data.id}
          email={data.email}
          fullName={data.fullName}
          onClose={() => setShowPermanentDelete(false)}
          onDeleted={async () => {
            await queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
            navigate(backTo, { replace: true });
          }}
        />
      ) : null}

      {resetPassword.isError && resetPassword.error instanceof ApiError ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert">
          {resetPassword.error.message}
        </div>
      ) : null}

      {resetResult ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm">
          <p className="font-medium text-amber-900">Password reset</p>
          <p className="mt-1 text-amber-800">
            A temporary password has been generated. Communicate it to the user out-of-band. They will
            be forced to change it on next sign-in.
          </p>
          <code
            className="mt-2 block break-all rounded bg-amber-100 p-2 text-sm font-mono text-amber-900 select-all"
            onClick={() => navigator.clipboard.writeText(resetResult.temporaryPassword)}
            style={{ cursor: "pointer" }}
            title="Click to copy"
          >
            {resetResult.temporaryPassword}
          </code>
          <button
            type="button"
            className="btn-secondary mt-3 text-xs"
            onClick={() => setResetResult(null)}
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {mutationError ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert">
          {mutationError.message}
        </div>
      ) : null}

      <section className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {data.candidateId ? <Detail label="Candidate ID" value={data.candidateId} /> : null}
        <Detail label="Email verified" value={data.isEmailVerified ? "Yes" : "No"} />
        <Detail label="Last signed in" value={data.lastLoginAt ? new Date(data.lastLoginAt).toLocaleString() : "Never"} />
        <Detail label="Account created" value={new Date(data.createdAt).toLocaleDateString()} />

        <Detail label="Must change password" value={data.mustChangePassword ? "Yes" : "No"} />
        <Detail label="Failed login attempts" value={String(data.failedLoginAttempts)} />
        <Detail label="Account locked" value={data.lockedUntil ? `Until ${new Date(data.lockedUntil).toLocaleTimeString()}` : "No"} />
        <Detail label="Mobile" value={data.mobile} />

        <Detail
          label="Roles"
          value={data.roles.length > 0 ? data.roles.map((r) => roleLabels[r] ?? r).join(", ") : "No roles"}
        />
        {data.revokedRoles.length > 0 ? (
          <Detail
            label="Revoked roles"
            value={data.revokedRoles.map((r) => `${roleLabels[r.code] ?? r.code} (${new Date(r.revokedAt).toLocaleDateString()})`).join(", ")}
          />
        ) : null}
        <Detail label="Profile last updated" value={new Date(data.updatedAt).toLocaleString()} />
      </section>

      {!data.isEmailVerified && (
        <section className="card p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <SectionHeading icon={MailWarning} accent="amber" title="Email not verified" />
              <p className="mt-1 text-sm text-ink-600">
                This user's email address has not been confirmed. You can manually verify it here.
              </p>
            </div>
            <button
              type="button"
              className="btn-primary"
              disabled={verifyEmail.isPending}
              onClick={() => verifyEmail.mutate()}
            >
              <Mail className="h-4 w-4" aria-hidden={true} />
              {verifyEmail.isPending ? "Verifying…" : "Verify email now"}
            </button>
          </div>
          {verifyEmail.isError && verifyEmail.error instanceof ApiError ? (
            <InlineError message={verifyEmail.error.message} />
          ) : null}
          {verifyEmail.isSuccess ? (
            <p className="mt-2 text-sm text-emerald-700" role="status">
              Email verification recorded.
            </p>
          ) : null}
        </section>
      )}

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={ShieldCheck} accent="violet" title="Roles" />
        {data.roles.length === 0 ? (
          <p className="mt-2 text-sm text-ink-500">This user has no roles assigned.</p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {data.roles.map((role) => (
              <StatusBadge key={role} tone="info">
                {roleLabels[role] ?? role}
              </StatusBadge>
            ))}
          </div>
        )}
        {data.revokedRoles.length > 0 ? (
          <div className="mt-4">
            <p className="text-sm font-medium text-ink-700">Previously revoked roles</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {data.revokedRoles.map((r) => (
                <span key={r.code} className="text-xs text-ink-500">
                  {roleLabels[r.code] ?? r.code} (revoked {new Date(r.revokedAt).toLocaleDateString()})
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={IdCard} accent="sky" title="Profile details" />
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

      <section className="card p-5 sm:p-6">
        <SectionHeading icon={FolderOpen} accent="blue" title="Associated cases" />
        {data.associatedCases.length === 0 ? (
          <p className="mt-2 text-sm text-ink-500">
            This user has no associated background verification cases.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-gradient-to-r from-blue-50/80 via-white to-violet-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr className="whitespace-nowrap">
                  <th scope="col" className="px-3 py-2">Case</th>
                  <th scope="col" className="px-3 py-2">Status</th>
                  <th scope="col" className="hidden px-3 py-2 sm:table-cell">Submitted</th>
                  <th scope="col" className="hidden px-3 py-2 sm:table-cell">Created</th>
                  <th scope="col" className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.associatedCases.map((c) => (
                  <tr key={c.id}>
                    <td className="px-3 py-2">
                      <span className="whitespace-nowrap rounded-lg bg-blue-50 px-2 py-1 font-mono text-[11px] font-semibold text-blue-700 ring-1 ring-inset ring-blue-100">{c.caseNumber}</span>
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge tone="neutral">{c.status.replace(/_/g, " ").toLowerCase()}</StatusBadge>
                    </td>
                    <td className="hidden px-3 py-2 text-ink-600 sm:table-cell">
                      {c.submittedAt ? new Date(c.submittedAt).toLocaleDateString() : "—"}
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-2 text-xs text-slate-500 sm:table-cell">
                      {new Date(c.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Link
                        to={`/ops/cases/${c.id}`}
                        className="whitespace-nowrap text-xs font-semibold text-blue-700 hover:underline"
                      >
                        View case →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card p-5 sm:p-6">
        <div className="flex items-center justify-between">
          <SectionHeading icon={ScrollText} accent="slate" title="Audit trail" />
          <span className="text-xs text-ink-500">{data.auditTrail.length} event(s)</span>
        </div>
        {data.auditTrail.length === 0 ? (
          <p className="mt-3 text-sm text-ink-500">No audit events found for this user.</p>
        ) : (
          <ol className="mt-3 space-y-3 border-l border-ink-200 pl-4">
            {data.auditTrail.map((event) => (
              <li key={event.id}>
                <div className="flex flex-col gap-0.5 sm:flex-row sm:items-start sm:justify-between sm:gap-2">
                  <p className="min-w-0 break-words text-sm font-semibold text-slate-900">
                    {event.action.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase())}
                  </p>
                  <span className="shrink-0 text-xs text-slate-500">
                    {new Date(event.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  {event.actorName ?? "System"}
                  {event.actorRole ? ` (${event.actorRole})` : ""}
                </p>
                {event.reason ? (
                  <p className="mt-1 text-sm text-ink-600">{event.reason}</p>
                ) : null}
                {event.ipAddress ? (
                  <p className="mt-1 text-xs text-ink-500">IP: {event.ipAddress}</p>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="card p-3 sm:p-4">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 sm:text-xs">{label}</p>
      <p className="mt-1 break-words text-sm font-semibold text-slate-900">{value}</p>
    </div>
  );
}

/**
 * Confirmation for permanent deletion. The admin must retype the user's email
 * address; the server checks it again.
 */
function PermanentDeleteDialog({
  userId,
  email,
  fullName,
  onClose,
  onDeleted,
}: {
  userId: string;
  email: string;
  fullName: string;
  onClose: () => void;
  onDeleted: () => Promise<void>;
}) {
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const remove = useMutation({
    mutationFn: () =>
      request<{ permanentlyDeleted: boolean; filesRemoved: number }>(`/admin/users/${userId}/permanent`, {
        method: "DELETE",
        body: { confirmEmail: typed.trim(), reason: reason.trim() || undefined },
      }),
    onSuccess: async () => {
      await onDeleted();
    },
  });
  const matches = typed.trim().toLowerCase() === email.trim().toLowerCase();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="permanent-delete-title"
    >
      <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl">
        <h2 id="permanent-delete-title" className="text-lg font-semibold text-red-700">
          Permanently delete {fullName}?
        </h2>
        <p className="mt-2 text-sm text-ink-700">
          This erases the account, profile, case and every uploaded document and file.
          <strong> It cannot be undone.</strong> The audit log keeps a record of the deletion.
        </p>
        <p className="mt-2 text-sm text-ink-600">
          Staff who recorded verification work on other cases cannot be erased; disable them instead.
        </p>

        <label className="label mt-4" htmlFor="confirm-delete-email">
          Type <span className="font-mono">{email}</span> to confirm
        </label>
        <input
          id="confirm-delete-email"
          className="input w-full"
          autoComplete="off"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />

        <label className="label mt-3" htmlFor="confirm-delete-reason">
          Reason (optional)
        </label>
        <input
          id="confirm-delete-reason"
          className="input w-full"
          value={reason}
          maxLength={1000}
          onChange={(event) => setReason(event.target.value)}
        />

        {remove.isError ? (
          <InlineError
            message={remove.error instanceof ApiError ? remove.error.message : "The user could not be deleted."}
          />
        ) : null}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn-secondary" disabled={remove.isPending} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-danger"
            disabled={!matches || remove.isPending}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? "Deleting…" : "Delete permanently"}
          </button>
        </div>
      </div>
    </div>
  );
}
