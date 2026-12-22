"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Ellipsis, Plus } from "lucide-react";
import type { PublicWebhookDeliveryAttempt, PublicWebhookEndpoint, PublicWebhookSubscription } from "@saas/contracts/webhooks";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { formatLastUsed } from "@/lib/agents";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import {
  deliveryResultText,
  endpointStatusText,
  endpointUrlError,
  eventCountText,
  selectionOf,
  subscriptionChanges,
} from "@/lib/webhooks";
import { EventPicker } from "./event-picker";
import { SecretField } from "./secret-field";

const EVENTS_URL = "https://github.com/marvelvarghese/keeper/blob/main/docs/api/events.md";
const VERIFY_URL = "https://github.com/marvelvarghese/keeper/blob/main/docs/api/README.md#webhooks";
const linkClass = "underline underline-offset-2 hover:text-foreground";

/** Settings → Webhooks (KU-3): shown to owners and admins. */
export function WebhooksSection() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const orgId = workspace.id;
  const [createOpen, setCreateOpen] = React.useState(false);
  const [openId, setOpenId] = React.useState<string | null>(null);

  const query = useQuery<PublicWebhookEndpoint[]>({
    queryKey: qk.webhooks(orgId),
    queryFn: async () => (await client.webhooks.listEndpoints(orgId)).endpoints,
  });
  const endpoints = query.data ?? [];
  const current = endpoints.find((e) => e.id === openId) ?? null;
  const refresh = () => qc.invalidateQueries({ queryKey: qk.webhooks(orgId) });

  if (current) return <EndpointPage orgId={orgId} endpoint={current} onBack={() => setOpenId(null)} onChanged={refresh} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          Send this workspace&apos;s events to a URL of yours.{" "}
          <a href={EVENTS_URL} target="_blank" rel="noreferrer" className={linkClass}>
            Events
          </a>{" "}
          ·{" "}
          <a href={VERIFY_URL} target="_blank" rel="noreferrer" className={linkClass}>
            Checking a signature
          </a>
        </p>
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden />
          Add endpoint
        </Button>
      </div>

      {query.isLoading ? (
        <div className="space-y-2.5 pt-2" aria-busy>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : query.error ? (
        <p className="text-sm text-faint">Couldn&apos;t load the endpoints.</p>
      ) : endpoints.length === 0 ? (
        <p className="rounded-md border border-border/70 px-4 py-4 text-sm text-faint">No endpoints</p>
      ) : (
        <ul className="divide-y divide-border/70 border-y border-border/70" aria-label="Webhook endpoints">
          {endpoints.map((endpoint) => (
            <EndpointRow key={endpoint.id} orgId={orgId} endpoint={endpoint} onOpen={() => setOpenId(endpoint.id)} />
          ))}
        </ul>
      )}

      <AddEndpointDialog open={createOpen} onOpenChange={setCreateOpen} orgId={orgId} onCreated={() => void refresh()} />
    </div>
  );
}

function useSubscriptions(orgId: string, endpointId: string) {
  const { client } = useSession();
  return useQuery<PublicWebhookSubscription[]>({
    queryKey: qk.webhookSubscriptions(orgId, endpointId),
    queryFn: async () => (await client.webhooks.listEndpointSubscriptions(orgId, endpointId)).subscriptions,
  });
}

function useDeliveries(orgId: string, endpointId: string) {
  const { client } = useSession();
  return useQuery<readonly PublicWebhookDeliveryAttempt[]>({
    queryKey: qk.webhookDeliveries(orgId, endpointId),
    queryFn: async () => (await client.webhooks.listDeliveryAttemptsPage(orgId, endpointId, { limit: 50 })).deliveryAttempts,
  });
}

function EndpointRow({ orgId, endpoint, onOpen }: { orgId: string; endpoint: PublicWebhookEndpoint; onOpen: () => void }) {
  const subscriptions = useSubscriptions(orgId, endpoint.id);
  const last = useDeliveries(orgId, endpoint.id).data?.[0];
  const parts = [
    subscriptions.data ? eventCountText(subscriptions.data) : null,
    endpointStatusText(endpoint),
    last ? `Last: ${deliveryResultText(last)}` : null,
  ].filter(Boolean);
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 rounded-sm px-1.5 py-3 text-left text-sm hover:bg-hover">
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block truncate font-medium text-foreground">{endpoint.url}</span>
          <span className="block text-xs text-muted-foreground">{parts.join(" · ")}</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden />
      </button>
    </li>
  );
}

function EndpointPage({
  orgId,
  endpoint,
  onBack,
  onChanged,
}: {
  orgId: string;
  endpoint: PublicWebhookEndpoint;
  onBack: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const subscriptions = useSubscriptions(orgId, endpoint.id);
  const deliveries = useDeliveries(orgId, endpoint.id);
  const [asking, setAsking] = React.useState<"rotate" | "delete" | null>(null);
  const [secret, setSecret] = React.useState<string | null>(null);
  const [replaying, setReplaying] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState(false);

  const run = async (work: () => Promise<unknown>, done: string, failed: string) => {
    try {
      await work();
      await onChanged();
      toast(done);
      return true;
    } catch {
      toast(failed);
      return false;
    }
  };

  const setActive = (on: boolean) =>
    run(
      () => (on ? client.webhooks.enableEndpoint(orgId, endpoint.id) : client.webhooks.disableEndpoint(orgId, endpoint.id)),
      on ? "Endpoint turned on" : "Endpoint turned off",
      "Couldn't change the endpoint",
    );

  const confirm = async () => {
    if (asking === "delete") {
      if (await run(() => client.webhooks.deleteEndpoint(orgId, endpoint.id), "Endpoint deleted", "Couldn't delete the endpoint")) onBack();
    } else if (asking === "rotate") {
      await run(
        async () => setSecret((await client.webhooks.rotateSecret(orgId, endpoint.id)).secret ?? null),
        "New secret made",
        "Couldn't make a new secret",
      );
    }
    setAsking(null);
  };

  const replay = async (id: string) => {
    setReplaying(id);
    try {
      const { deliveryAttempt } = await client.webhooks.replayDelivery(orgId, id);
      toast(deliveryAttempt.status === "success" ? "Delivered" : `Not delivered: ${deliveryResultText(deliveryAttempt)}`);
      await qc.invalidateQueries({ queryKey: qk.webhookDeliveries(orgId, endpoint.id) });
    } catch {
      toast("Couldn't replay that delivery");
    } finally {
      setReplaying(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to endpoints"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10 touch:w-10"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
          <h3 className="break-all text-sm font-medium text-foreground">{endpoint.url}</h3>
          <p className="text-xs text-muted-foreground">
            {[endpointStatusText(endpoint), subscriptions.data ? eventCountText(subscriptions.data) : null].filter(Boolean).join(" · ")}
          </p>
        </div>
        <Button size="sm" variant="secondary" disabled={!subscriptions.data} onClick={() => setEditing(true)}>
          Events
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Endpoint actions"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground data-[state=open]:bg-hover touch:h-10 touch:w-10"
          >
            <Ellipsis className="h-4 w-4" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void setActive(endpoint.status !== "active")}>
              {endpoint.status === "active" ? "Turn off" : "Turn on"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setAsking("rotate")}>Rotate secret</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onSelect={() => setAsking("delete")}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <section aria-label="Deliveries">
        <h4 className="pb-1.5 text-xs font-medium text-muted-foreground">Deliveries</h4>
        {deliveries.isLoading ? (
          <Skeleton className="h-10 w-full" />
        ) : deliveries.error ? (
          <p className="text-sm text-faint">Couldn&apos;t load the deliveries.</p>
        ) : (deliveries.data ?? []).length === 0 ? (
          <p className="rounded-md border border-border/70 px-4 py-4 text-sm text-faint">
            Nothing sent yet. An event arrives within a minute of happening.
          </p>
        ) : (
          <ul className="divide-y divide-border/70 border-y border-border/70">
            {(deliveries.data ?? []).map((d) => (
              <li key={d.id} className="flex items-center gap-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <code className="block truncate font-mono text-xs text-foreground">{d.eventType}</code>
                  <p className="text-xs text-muted-foreground">
                    {[
                      <time key="at" dateTime={d.createdAt} title={new Date(d.createdAt).toLocaleString()}>
                        {formatLastUsed(d.createdAt)}
                      </time>,
                      deliveryResultText(d),
                      d.attemptNumber > 1 ? `${d.attemptNumber} tries` : null,
                    ]
                      .filter((x) => x !== null)
                      .map((x, i) => (
                        <React.Fragment key={i}>
                          {i > 0 ? " · " : null}
                          {x}
                        </React.Fragment>
                      ))}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Replay ${d.eventType}`}
                  loading={replaying === d.id}
                  disabled={replaying !== null || endpoint.status !== "active"}
                  onClick={() => void replay(d.id)}
                >
                  Replay
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={asking === "delete" ? "Delete this endpoint?" : "Make a new signing secret?"}
        description={
          asking === "delete"
            ? "Its events and deliveries go with it. This can't be undone."
            : "Deliveries carry the old signature too for a day, so there is time to switch."
        }
        confirmLabel={asking === "delete" ? "Delete" : "Rotate secret"}
        onConfirm={confirm}
      />
      <SecretDialog secret={secret} onDone={() => setSecret(null)} />
      {editing && subscriptions.data ? (
        <EditEventsDialog
          orgId={orgId}
          endpointId={endpoint.id}
          current={subscriptions.data}
          onClose={() => setEditing(false)}
          onSaved={() => qc.invalidateQueries({ queryKey: qk.webhookSubscriptions(orgId, endpoint.id) })}
        />
      ) : null}
    </div>
  );
}

function SecretDialog({ secret, onDone }: { secret: string | null; onDone: () => void }) {
  return (
    <Dialog open={secret !== null} onOpenChange={(open) => !open && onDone()}>
      <DialogContent
        className="w-[min(440px,calc(100vw-24px))]"
        aria-describedby={undefined}
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <DialogTitle className="text-base font-semibold">Copy the signing secret</DialogTitle>
        <div className="space-y-4 pt-1">
          <p className="text-sm text-muted-foreground">You won&apos;t see this secret again. Use it to check that a delivery came from Keeper.</p>
          {secret ? <SecretField label="Signing secret" value={secret} /> : null}
          <div className="flex justify-end pt-1">
            <Button type="button" onClick={onDone}>
              Done
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EditEventsDialog({
  orgId,
  endpointId,
  current,
  onClose,
  onSaved,
}: {
  orgId: string;
  endpointId: string;
  current: PublicWebhookSubscription[];
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const { client } = useSession();
  const { toast } = useToast();
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(() => selectionOf(current));
  const [saving, setSaving] = React.useState(false);

  const save = async () => {
    setSaving(true);
    const { add, enable, remove } = subscriptionChanges(current, selected);
    try {
      // The new ones first, so nothing kept is missed in between.
      for (const eventType of add) await client.webhooks.createSubscription(orgId, { endpointId, eventType });
      for (const id of enable) await client.webhooks.updateSubscription(orgId, id, { enabled: true });
      for (const id of remove) await client.webhooks.deleteSubscription(orgId, id);
      await onSaved();
      toast("Events saved");
      onClose();
    } catch {
      await onSaved();
      toast("Couldn't save every change");
      onClose();
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="w-[min(480px,calc(100vw-24px))]" aria-describedby={undefined}>
        <DialogTitle className="text-base font-semibold">Events</DialogTitle>
        <div className="space-y-4 pt-1">
          <EventPicker value={selected} onChange={setSelected} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" loading={saving} disabled={selected.size === 0} onClick={() => void save()}>
              Save
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AddEndpointDialog({
  open,
  onOpenChange,
  orgId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  onCreated: () => void;
}) {
  const { client } = useSession();
  const { toast } = useToast();
  const [url, setUrl] = React.useState("");
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [secret, setSecret] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) return;
    setUrl("");
    setSelected(new Set());
    setError(null);
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const wrong = endpointUrlError(url) ?? (selected.size === 0 ? "Choose at least one event" : null);
    if (wrong) {
      setError(wrong);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const made = await client.webhooks.createEndpoint(orgId, { url: url.trim() });
      let missed = false;
      for (const eventType of selected) {
        await client.webhooks.createSubscription(orgId, { endpointId: made.endpoint.id, eventType }).catch(() => (missed = true));
      }
      if (missed) toast("Some events weren't added. Open the endpoint to add them.");
      onOpenChange(false);
      setSecret(made.secret ?? null);
      onCreated();
    } catch {
      setError("Couldn't add the endpoint. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => (next || !submitting) && onOpenChange(next)}>
        <DialogContent className="w-[min(480px,calc(100vw-24px))]" aria-describedby={undefined}>
          <DialogTitle className="text-base font-semibold">Add endpoint</DialogTitle>
          <form onSubmit={(e) => void submit(e)} className="space-y-4 pt-1" noValidate>
            <div className="space-y-1.5">
              <label htmlFor="webhook-url" className="text-xs font-medium text-muted-foreground">
                URL
              </label>
              <Input
                id="webhook-url"
                type="url"
                autoFocus
                maxLength={2048}
                placeholder="https://example.com/keeper"
                value={url}
                aria-invalid={error !== null && endpointUrlError(url) !== null}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setError(null);
                }}
              />
            </div>
            <EventPicker
              value={selected}
              onChange={(next) => {
                setSelected(next);
                setError(null);
              }}
            />
            {error ? (
              <p role="alert" className="text-xs text-destructive-strong">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="secondary" disabled={submitting} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={submitting}>
                Add endpoint
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <SecretDialog secret={secret} onDone={() => setSecret(null)} />
    </>
  );
}
