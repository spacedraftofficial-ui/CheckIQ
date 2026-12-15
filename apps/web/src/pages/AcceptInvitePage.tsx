import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CheckCircle2, Lock } from "lucide-react";
import { ApiError, request } from "../lib/api";
import { AuthLayout } from "../components/Footer";

const inputClass =
  "block w-full rounded-xl border-0 bg-slate-50 py-3 px-3.5 text-sm text-slate-900 shadow-sm ring-1 ring-inset ring-slate-200 transition placeholder:text-slate-400 hover:bg-white hover:ring-slate-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500";

/**
 * Set-password page for candidates invited through COSMO HR. The one-time
 * token arrives in the invitation email link (`/accept-invite?token=…`).
 */
export function AcceptInvitePage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ email: string; candidateId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const passwordsMatch = password.length > 0 && password === confirmPassword;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await request<{ email: string; candidateId: string }>("/auth/accept-invite", {
        body: { token, password, confirmPassword },
        auth: false,
      });
      setDone(result);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "We could not set your password. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      <div className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-md flex-col justify-center px-4 py-10 sm:px-6 sm:py-14">
        <div className="surface-solid animate-fade-in-up p-6 sm:p-8">
          {done ? (
            <div className="text-center">
              <div className="mb-4 flex justify-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100">
                  <CheckCircle2 className="h-6 w-6 text-emerald-600" aria-hidden="true" />
                </div>
              </div>
              <h1 className="text-xl font-bold text-ink-900 sm:text-2xl">Your account is ready</h1>
              <p className="mt-2 text-sm text-ink-600">
                Your Candidate ID is <strong className="font-mono">{done.candidateId}</strong>. Sign in with{" "}
                <strong>{done.email}</strong> and your new password to upload your documents.
              </p>
              <Link to="/login" className="btn-primary mt-6 inline-flex w-full justify-center">
                Sign in
              </Link>
            </div>
          ) : (
            <>
              <h1 className="text-2xl font-bold text-ink-900 sm:text-3xl">Set your password</h1>
              <p className="mt-2 text-sm text-ink-600">
                You have been invited to complete a background verification. Choose a password to open your
                account.
              </p>
              {!token ? (
                <p className="mt-6 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800" role="alert">
                  This link is incomplete. Open the link from your invitation email again.
                </p>
              ) : (
                <form className="mt-8 space-y-5" onSubmit={handleSubmit} noValidate>
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-slate-800" htmlFor="invite-password">
                      New password
                    </label>
                    <div className="relative">
                      <Lock
                        className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                        aria-hidden="true"
                      />
                      <input
                        id="invite-password"
                        type="password"
                        autoComplete="new-password"
                        className={`${inputClass} pl-10`}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        required
                      />
                    </div>
                    <p className="mt-1 text-xs text-ink-500">
                      At least 10 characters with upper and lower case, a digit and a symbol.
                    </p>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-slate-800" htmlFor="invite-confirm">
                      Confirm password
                    </label>
                    <input
                      id="invite-confirm"
                      type="password"
                      autoComplete="new-password"
                      className={inputClass}
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      required
                    />
                    {!passwordsMatch && confirmPassword.length > 0 ? (
                      <p className="mt-1 text-xs text-rose-600">Passwords do not match</p>
                    ) : null}
                  </div>
                  {error ? (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800" role="alert">
                      {error}
                    </div>
                  ) : null}
                  <button
                    type="submit"
                    className="btn-primary inline-flex w-full justify-center"
                    disabled={submitting || !passwordsMatch}
                  >
                    {submitting ? "Saving…" : "Set password"}
                  </button>
                </form>
              )}
              <p className="mt-8 text-center text-sm text-ink-600">
                Already set a password?{" "}
                <Link to="/login" className="font-semibold text-blue-700 underline">
                  Sign in
                </Link>
              </p>
            </>
          )}
        </div>
      </div>
    </AuthLayout>
  );
}
