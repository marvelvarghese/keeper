"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Plus } from "lucide-react";
import type { PublicSlackDestination } from "@saas/contracts/slack";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { KeeperError } from "@saas/sdk";
import { formatLastUsed } from "@/lib/agents";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { slackFormErrors, slackStatusText } from "@/lib/slack";
import { Field } from "./field";

const SLACK_HELP_URL = "https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/";

/** The server's words when it has some for the person ("at most 50 channels"), else ours. */
function reason(error: unknown, fallback: string): string {
  return error instanceof KeeperError && (error.status === 409 || error.status === 429) && error.message ? error.message : fallback;
}

/** Settings → Integrations (KU-6): shown to owners and admins. */
export function IntegrationsSection() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const orgId = workspace.id;
  const [editing, setEditing] = React.useState<PublicSlackDestination | "new" | null>(null);
  const [removing, setRemoving] = React.useState<PublicSlackDestination | null>(null);
  const [testing, setTesting] = React.useState<string | null>(null);

  const query = useQuery({
    queryKey: qk.slackDestinations(orgId),
    queryFn: async () => (await client.slack.list(orgId)).destinations,
  });
  const channels = query.data ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: qk.slackDestinations(orgId) });

  const test = async (channel: PublicSlackDestination) => {
    setTesting(channel.id);
    try {
      const { sent, problem } = await client.slack.test(orgId, channel.id);
      toast(sent ? `Posted to ${channel.name}` : `Not posted: ${problem ?? "Slack refused it"}`);
      await refresh();
    } catch (error) {
      toast(reason(error, "Couldn't send the test"));
      await refresh();
    } finally {
      setTesting(null);
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      await client.slack.delete(orgId, removing.id);
      await refresh();
      toast("Channel removed");
    } catch {
      toast("Couldn't remove the channel");
      await refresh();
    }
    setRemoving(null);
  };

  return (
    <section aria-label="Slack" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-foreground">Slack</h3>
          <p className="text-sm text-muted-foreground">
            Channels a database&apos;s automations can post to.
          </p>
        </div>
        <Button size="sm" onClick={() => setEditing("new")}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden />
          Add a channel
        </Button>
      </div>

      {query.isLoading ? (
        <div className="space-y-2.5" aria-busy>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : query.error ? (
        <p className="text-sm text-faint">Couldn&apos;t load the channels.</p>
      ) : channels.length === 0 ? (
        <p className="rounded-md border border-border/70 px-4 py-4 text-sm text-faint">No channels</p>
      ) : (
        <ul className="divide-y divide-border/70 border-y border-border/70" aria-label="Slack channels">
          {channels.map((channel) => (
            <li key={channel.id} className="flex items-center gap-2 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-foreground">{channel.name}</p>
                <p className="text-xs text-muted-foreground">{slackStatusText(channel, formatLastUsed)}</p>
              </div>
              <Button size="sm" variant="secondary" aria-label={`Send a test to ${channel.name}`} loading={testing === channel.id} disabled={testing !== null} onClick={() => void test(channel)}>
                Send test
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={`Actions for ${channel.name}`}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground data-[state=open]:bg-hover touch:h-10 touch:w-10"
                >
                  <Ellipsis className="h-4 w-4" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setEditing(channel)}>Edit</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem destructive onSelect={() => setRemoving(channel)}>
                    Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ))}
        </ul>
      )}

      {editing ? <ChannelDialog orgId={orgId} channel={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} /> : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name ?? "this channel"}?`}
        description="Automations that post to it will fail until they are changed."
        confirmLabel="Remove"
        onConfirm={remove}
      />
    </section>
  );
}

function ChannelDialog({ orgId, channel, onClose, onSaved }: { orgId: string; channel: PublicSlackDestination | null; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { client } = useSession();
  const { toast } = useToast();
  const [name, setName] = React.useState(channel?.name ?? "");
  const [url, setUrl] = React.useState("");
  const [errors, setErrors] = React.useState<{ name?: string; url?: string; form?: string }>({});
  const [saving, setSaving] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const wrong = slackFormErrors({ name, url }, channel !== null);
    setErrors(wrong);
    if (wrong.name || wrong.url) return;
    setSaving(true);
    try {
      if (channel) await client.slack.update(orgId, channel.id, { name: name.trim(), ...(url.trim() ? { url: url.trim() } : {}) });
      else await client.slack.create(orgId, { name: name.trim(), url: url.trim() });
      await onSaved();
      toast(channel ? "Channel saved" : "Channel added");
      onClose();
    } catch (error) {
      setErrors({ form: reason(error, "Couldn't save the channel. Try again.") });
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="w-[min(480px,calc(100vw-24px))]" aria-describedby={undefined}>
        <DialogTitle className="text-base font-semibold">{channel ? "Edit channel" : "Add a Slack channel"}</DialogTitle>
        <form onSubmit={(e) => void submit(e)} className="space-y-4 pt-1" noValidate>
          <Field label="Name" htmlFor="slack-name">
            <Input id="slack-name" autoFocus maxLength={80} placeholder="#ops" value={name} aria-invalid={errors.name !== undefined} aria-describedby={errors.name ? "slack-name-error" : undefined} onChange={(e) => setName(e.target.value)} />
            {errors.name ? (
              <p id="slack-name-error" className="pt-1 text-xs text-destructive">
                {errors.name}
              </p>
            ) : null}
          </Field>
          <Field label={channel ? "New webhook URL" : "Webhook URL"} htmlFor="slack-url">
            <Input
              id="slack-url"
              // Not type=url or password: no browser should offer to keep it.
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={300}
              placeholder={channel ? "Leave empty to keep the one it has" : "https://hooks.slack.com/services/…"}
              value={url}
              aria-invalid={errors.url !== undefined}
              aria-describedby={errors.url ? "slack-url-error slack-url-help" : "slack-url-help"}
              onChange={(e) => setUrl(e.target.value)}
            />
            {errors.url ? (
              <p id="slack-url-error" className="pt-1 text-xs text-destructive">
                {errors.url}
              </p>
            ) : null}
            <p id="slack-url-help" className="pt-1 text-xs text-muted-foreground">
              <a href={SLACK_HELP_URL} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
                Make one in Slack
              </a>{" "}
              for the channel. It is stored encrypted and not shown again.
            </p>
          </Field>
          {errors.form ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.form}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {channel ? "Save" : "Add"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
