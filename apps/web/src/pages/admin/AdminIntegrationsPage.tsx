import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, KeyRound, Link2, RefreshCw, Send, Webhook } from "lucide-react";
import type {
  IntegrationClientView,
  IntegrationSettingsView,
  OutboxEventView,
  OutboxStatus,
} from "@checkiq/contracts";
import { ApiError, request } from "../../lib/api";
import { ErrorState, InlineError, LoadingBlock } from "../../components/States";
import { PageHero, SectionHeading, Segmented } from "../../components/StaffUI";

interface Overview {
  settings: IntegrationSettingsView;
  clients: IntegrationClientView[];
}

function when(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function errorText(error: unknown): string | null {
  if (!error) return null;
  return error instanceof ApiError ? error.message : "Something went wrong. Please try again.";
}

/** Shown once, right after a key or secret is created. */
function OneTimeSecret({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4" role="status">
      <p className="flex items-center gap-2 text-sm font-semibold text-amber-900">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        Copy the {label} now. It will not be shown again.
      </p>
      <code className="mt-2 block break-all rounded-lg bg-white p-3 font-mono text-sm text-slate-900 ring-1 ring-amber-200">
        {value}
      </code>
      <button type="button" className="btn-secondary mt-3" onClick={onDone}>
        I have copied it
      </button>
    </div>
  );
}

/**
 * Settings → COSMO HR integration (Super Administrator only).
 * The contract COSMO builds against is docs/11-cosmo-integration.md.
 */
export function AdminIntegrationsPage() {
  const queryClient = useQueryClient();
  const [clientName, setClientName] = useState("COSMO HR");
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ label: string; value: string } | null>(null);
  const [eventStatus, setEventStatus] = useState<OutboxStatus>("DEAD");

  const overview = useQuery({
    queryKey: ["admin", "integrations"],
    queryFn: () => request<Overview>("/admin/integrations"),
  });

  const events = useQuery({
    queryKey: ["admin", "integrations", "events", eventStatus],
    queryFn: () => request<OutboxEventView[]>(`/admin/integrations/events?status=${eventStatus}`),
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["admin", "integrations"] });
  };

  const createClient = useMutation({
    mutationFn: () =>
      request<{ client: IntegrationClientView; key: string }>("/admin/integrations/clients", {
        body: { name: clientName.trim() },
      }),
    onSuccess: async (result) => {
      setRevealed({ label: "integration key", value: result.key });
      await refresh();
    },
  });

  const clientAction = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "rotate" | "revoke" }) =>
      request<{ client: IntegrationClientView; key?: string }>(`/admin/integrations/clients/${id}/${action}`, {
        method: "POST",
        body: {},
      }),
    onSuccess: async (result) => {
      if (result.key) setRevealed({ label: "new integration key", value: result.key });
      await refresh();
    },
  });

  const saveUrl = useMutation({
    mutationFn: (url: string) =>
      request<IntegrationSettingsView>("/admin/integrations/settings", { method: "PUT", body: { webhookUrl: url } }),
    onSuccess: async () => {
      setWebhookUrl(null);
      await refresh();
    },
  });

  const rotateSecret = useMutation({
    mutationFn: () =>
      request<{ secret: string }>("/admin/integrations/settings/rotate-secret", { method: "POST", body: {} }),
    onSuccess: async (result) => {
      setRevealed({ label: "signing secret", value: result.secret });
      await refresh();
    },
  });

  const clearPrevious = useMutation({
    mutationFn: () => request("/admin/integrations/settings/clear-previous-secret", { method: "POST", body: {} }),
    onSuccess: refresh,
  });

  const resend = useMutation({
    mutationFn: (id: string) => request(`/admin/integrations/events/${id}/resend`, { method: "POST", body: {} }),
    onSuccess: refresh,
  });

  if (overview.isLoading) return <LoadingBlock label="Loading the COSMO integration" />;
  if (overview.isError || !overview.data) {
    return (
      <ErrorState
        title="We could not load the integration settings"
        message={errorText(overview.error) ?? undefined}
        onRetry={() => void overview.refetch()}
      />
    );
  }

  const { settings, clients } = overview.data;
  const urlValue = webhookUrl ?? settings.webhookUrl ?? "";

  return (
    <div className="space-y-6">
      <PageHero
        icon={Link2}
        accent="violet"
        eyebrow="Settings"
        title="COSMO HR integration"
        back={{ to: "/admin/config", label: "Settings" }}
        description="COSMO sends candidates for background verification and receives every case change as a signed webhook."
      />

      {!settings.enabled ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="status">
          The integration is switched off on this server (<code>COSMO_INTEGRATION_ENABLED</code>). You can prepare
          keys and the webhook here, but COSMO's calls are refused and no events are sent until it is switched on.
        </div>
      ) : null}

      {revealed ? <OneTimeSecret label={revealed.label} value={revealed.value} onDone={() => setRevealed(null)} /> : null}

      <section className="card space-y-4 p-5 sm:p-6">
        <SectionHeading
          icon={KeyRound}
          accent="blue"
          title="Integration keys"
          description="COSMO sends its key as Authorization: Bearer <key>. Rotating replaces the key at once; revoking stops it for good."
        />
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            createClient.mutate();
          }}
        >
          <input
            aria-label="Client name"
            className="input min-w-0 flex-1"
            value={clientName}
            onChange={(event) => setClientName(event.target.value)}
            maxLength={120}
          />
          <button type="submit" className="btn-primary" disabled={createClient.isPending || clientName.trim().length < 2}>
            Create key
          </button>
        </form>
        <InlineError message={errorText(createClient.error) ?? errorText(clientAction.error)} />
        {clients.length === 0 ? (
          <p className="text-sm text-slate-500">No keys yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {clients.map((client) => (
              <li key={client.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900">
                    {client.name}{" "}
                    {client.revokedAt ? (
                      <span className="ml-1 rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-700">Revoked</span>
                    ) : null}
                  </p>
                  <p className="text-xs text-slate-500">
                    <span className="font-mono">{client.keyPrefix}…</span> · created {when(client.createdAt)} · last used{" "}
                    {when(client.lastUsedAt)}
                  </p>
                </div>
                {!client.revokedAt ? (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={clientAction.isPending}
                      onClick={() => {
                        if (window.confirm(`Rotate the key for ${client.name}? The current key stops working at once.`)) {
                          clientAction.mutate({ id: client.id, action: "rotate" });
                        }
                      }}
                    >
                      Rotate
                    </button>
                    <button
                      type="button"
                      className="btn-secondary text-rose-700"
                      disabled={clientAction.isPending}
                      onClick={() => {
                        if (window.confirm(`Revoke the key for ${client.name}? This cannot be undone.`)) {
                          clientAction.mutate({ id: client.id, action: "revoke" });
                        }
                      }}
                    >
                      Revoke
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card space-y-4 p-5 sm:p-6">
        <SectionHeading
          icon={Webhook}
          accent="emerald"
          title="Webhook"
          description="Where CheckIQ sends case events, and the secret it signs them with."
        />
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            saveUrl.mutate(urlValue.trim());
          }}
        >
          <input
            aria-label="Webhook URL"
            type="url"
            placeholder="https://thecosmo.org/api/checkiq/webhook"
            className="input min-w-0 flex-1"
            value={urlValue}
            onChange={(event) => setWebhookUrl(event.target.value)}
          />
          <button type="submit" className="btn-primary" disabled={saveUrl.isPending}>
            Save URL
          </button>
        </form>
        <InlineError message={errorText(saveUrl.error)} />
        <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
          <span>
            Signing secret: <strong>{settings.hasSigningSecret ? "set" : "not set"}</strong>
            {settings.hasPreviousSigningSecret ? " (previous secret still signing)" : ""} · rotated{" "}
            {when(settings.secretRotatedAt)}
          </span>
          <button
            type="button"
            className="btn-secondary"
            disabled={rotateSecret.isPending}
            onClick={() => {
              if (
                !settings.hasSigningSecret ||
                window.confirm("Create a new signing secret? The current one keeps signing alongside it until you retire it.")
              ) {
                rotateSecret.mutate();
              }
            }}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> {settings.hasSigningSecret ? "Rotate secret" : "Create secret"}
          </button>
          {settings.hasPreviousSigningSecret ? (
            <button type="button" className="btn-secondary" disabled={clearPrevious.isPending} onClick={() => clearPrevious.mutate()}>
              Retire previous secret
            </button>
          ) : null}
        </div>
        <InlineError message={errorText(rotateSecret.error) ?? errorText(clearPrevious.error)} />
      </section>

      <section className="card space-y-4 p-5 sm:p-6">
        <SectionHeading
          icon={Send}
          accent="amber"
          title="Event deliveries"
          description="Failed deliveries are retried after 1 minute, 5 minutes, 15 minutes, 1 hour and 6 hours, then stop here."
          actions={
            <Segmented
              label="Delivery status"
              value={eventStatus}
              onChange={setEventStatus}
              options={[
                { value: "DEAD", label: "Failed" },
                { value: "PENDING", label: "Waiting" },
                { value: "DELIVERED", label: "Delivered" },
              ]}
            />
          }
        />
        <InlineError message={errorText(resend.error)} />
        {events.isLoading ? (
          <LoadingBlock label="Loading events" />
        ) : (events.data ?? []).length === 0 ? (
          <p className="text-sm text-slate-500">Nothing here.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Event</th>
                  <th className="py-2 pr-3">Case</th>
                  <th className="py-2 pr-3">Attempts</th>
                  <th className="py-2 pr-3">Last result</th>
                  <th className="py-2 pr-3">Created</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(events.data ?? []).map((event) => (
                  <tr key={event.id}>
                    <td className="py-2 pr-3 font-mono text-xs">{event.eventType}</td>
                    <td className="py-2 pr-3 font-mono text-xs">{event.caseNumber ?? "—"}</td>
                    <td className="py-2 pr-3">{event.attempts}</td>
                    <td className="py-2 pr-3 text-xs text-slate-600">
                      {event.deliveredAt ? `Delivered ${when(event.deliveredAt)}` : event.lastError ?? "Not tried yet"}
                    </td>
                    <td className="py-2 pr-3 text-xs text-slate-600">{when(event.createdAt)}</td>
                    <td className="py-2 text-right">
                      {event.status !== "DELIVERED" ? (
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={resend.isPending}
                          onClick={() => resend.mutate(event.id)}
                        >
                          Resend
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
