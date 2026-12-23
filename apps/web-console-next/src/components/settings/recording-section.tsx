"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RECORDING_RULE_MESSAGE_MAX_LENGTH, RECORDING_RULES_MAX, type ListRecordingRulesResponse, type PublicRecordingRule, type RecordingRuleAction } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { RULE_ACTIONS, RULE_KINDS, ruleWhen, termsText, whenLine, type RuleKind } from "@/lib/meetings/rules";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { Field } from "./field";
import { WorkspaceChoices } from "./workspace-choices";

/** What the workspace's meetings may do, for its owners and admins: recording (KW-3), and AI and what is kept (KW-4). */
export function RecordingSection() {
  return (
    <div className="space-y-10">
      <RecordingRules />
      <WorkspaceChoices />
    </div>
  );
}

function RecordingRules() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = qk.recordingRules(workspace.id);
  const rules = useQuery<ListRecordingRulesResponse>({ queryKey: key, queryFn: () => client.meetings.rules.list(workspace.id) });
  /** The rule being written: an existing one, or `new`. */
  const [editing, setEditing] = React.useState<PublicRecordingRule | "new" | null>(null);
  const [deleting, setDeleting] = React.useState<PublicRecordingRule | null>(null);

  if (rules.isLoading) return <Skeleton className="h-24 w-full" aria-busy />;
  if (!rules.data)
    return (
      <div>
        <p className="text-muted-foreground">Couldn&apos;t load the recording rules.</p>
        <Button variant="secondary" className="mt-3" onClick={() => void rules.refetch()}>
          Try again
        </Button>
      </div>
    );
  const list = rules.data.rules;
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: key });
    // What the app says before a recording starts.
    void qc.invalidateQueries({ queryKey: qk.meetings(workspace.id) });
  };
  const remove = async () => {
    if (!deleting) return;
    try {
      await client.meetings.rules.delete(workspace.id, deleting.id);
      await refresh();
    } catch {
      toast("Couldn't delete the rule");
    }
  };

  return (
    <div>
      <h3 className="text-sm font-medium">Which meetings may be recorded</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        For everyone in the workspace, owners and admins too. When more than one rule fits a meeting, the strictest applies.
      </p>
      <ul className="mt-3 divide-y border-y empty:hidden">
        {list.map((rule) =>
          editing !== "new" && editing?.id === rule.id ? (
            <li key={rule.id} className="py-3">
              <RuleForm orgId={workspace.id} rule={rule} onDone={() => setEditing(null)} onSaved={refresh} />
            </li>
          ) : (
            <li key={rule.id} className="flex items-start justify-between gap-4 py-2.5">
              <div className="min-w-0 break-words text-sm">
                <p>
                  <span className="font-medium">{RULE_ACTIONS.find((a) => a.value === rule.action)?.label ?? rule.action}</span>
                  <span className="text-muted-foreground"> when </span>
                  {lowerFirst(whenLine(rule.when))}
                </p>
                {rule.message ? <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">{rule.message}</p> : null}
              </div>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant="quiet" onClick={() => setEditing(rule)}>
                  Edit
                </Button>
                <Button size="sm" variant="quiet" onClick={() => setDeleting(rule)}>
                  Delete
                </Button>
              </div>
            </li>
          ),
        )}
      </ul>
      {editing === "new" ? (
        <div className="mt-4">
          <RuleForm orgId={workspace.id} rule={null} onDone={() => setEditing(null)} onSaved={refresh} />
        </div>
      ) : list.length < RECORDING_RULES_MAX ? (
        <Button variant="secondary" className="mt-3" onClick={() => setEditing("new")}>
          Add a rule
        </Button>
      ) : null}
      <p className="mt-4 text-sm text-muted-foreground">
        Rules go by the title and by who was invited when the meeting was made from its calendar event, not by who came. Someone who changes the title, or
        starts a note without the event, gets round them; a rule for meetings without an event covers the second. They can&apos;t stop another app from
        recording. A new &quot;Don&apos;t record&quot; rule ends a recording under way within two minutes; what was written down before stays. The
        others apply when the next one starts. A recording made offline is checked when it arrives, and deleted if a rule doesn&apos;t allow it.
      </p>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        title="Delete this rule?"
        description="Meetings it held back can be recorded again."
        confirmLabel="Delete rule"
        onConfirm={remove}
      />
    </div>
  );
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

const TEXTAREA =
  "w-full max-w-[420px] rounded-md border bg-background px-2.5 py-2 text-base leading-normal placeholder:text-muted-foreground md:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function RuleForm({ orgId, rule, onDone, onSaved }: { orgId: string; rule: PublicRecordingRule | null; onDone: () => void; onSaved: () => Promise<void> }) {
  const { client } = useSession();
  const id = React.useId();
  const [action, setAction] = React.useState<RecordingRuleAction>(rule?.action ?? "block");
  const [kind, setKind] = React.useState<RuleKind>(rule?.when.kind ?? "outside");
  const [terms, setTerms] = React.useState(rule ? termsText(rule.when) : "");
  const [message, setMessage] = React.useState(rule?.message ?? "");
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const listed = kind === "domain" || kind === "title";

  const save = async () => {
    const read = ruleWhen(kind, terms);
    if ("problem" in read) return setProblem(read.problem);
    setSaving(true);
    setProblem(null);
    try {
      const body = { action, when: read.when, message: message.trim() || null };
      if (rule) await client.meetings.rules.update(orgId, rule.id, body);
      else await client.meetings.rules.create(orgId, body);
      await onSaved();
      onDone();
    } catch (err) {
      setProblem((err as { status?: number } | null)?.status === 422 && listed ? "One of these can't be used. Check the spelling" : "Couldn't save the rule. Try again");
      setSaving(false);
    }
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label="When">
        <Select value={kind} onValueChange={(v) => (setKind(v as RuleKind), setTerms(""), setProblem(null))}>
          <SelectTrigger className="w-full max-w-[420px]" aria-label="When">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RULE_KINDS.map((k) => (
              <SelectItem key={k.value} value={k.value}>
                {k.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {kind === "outside" ? (
          <p className="mt-1.5 text-sm text-muted-foreground">Anyone who isn&apos;t a member here or on one of the workspace&apos;s verified domains, or whose address the calendar hides. A guest list the calendar doesn&apos;t give can&apos;t be checked.</p>
        ) : null}
      </Field>
      {listed ? (
        <Field label={kind === "domain" ? "Domains, one a line" : "Words or phrases, one a line"} htmlFor={`${id}-terms`}>
          <textarea
            id={`${id}-terms`}
            rows={3}
            value={terms}
            placeholder={kind === "domain" ? "acme.com" : "interview"}
            onChange={(e) => (setTerms(e.target.value), setProblem(null))}
            aria-invalid={problem !== null}
            aria-describedby={problem ? `${id}-problem` : undefined}
            spellCheck={false}
            className={TEXTAREA}
          />
        </Field>
      ) : null}
      <Field label="Then">
        <Select value={action} onValueChange={(v) => setAction(v as RecordingRuleAction)}>
          <SelectTrigger className="w-full max-w-[420px]" aria-label="Then">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RULE_ACTIONS.map((a) => (
              <SelectItem key={a.value} value={a.value}>
                {a.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field label="What the member reads (optional)" htmlFor={`${id}-message`}>
        <textarea
          id={`${id}-message`}
          rows={2}
          maxLength={RECORDING_RULE_MESSAGE_MAX_LENGTH}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          className={TEXTAREA}
        />
      </Field>
      {problem ? (
        <p id={`${id}-problem`} role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" loading={saving}>
          {rule ? "Save" : "Add rule"}
        </Button>
        <Button variant="quiet" disabled={saving} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
