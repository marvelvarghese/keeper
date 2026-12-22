"use client";

// KU-5: a database's automations (keeper-automation design §4.5). The view
// bar's ⚡ lists them with a switch and how the last run went; one opens in a
// dialog of three blocks, When, If and Then, each line a sentence of selects,
// with its run log under them. Members who can edit the database see it. The
// logic is in lib/automations.ts.

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X, Zap } from "lucide-react";
import { TITLE_KEY, type ActionValue } from "@saas/contracts/actions";
import { AUTOMATION_LIMITS, TRIGGER_ACTOR_TOKEN, type AutomationAction, type AutomationInput, type AutomationTrigger, type PublicAutomation } from "@saas/contracts/automations";
import type { DateValue, PropertyValue, PublicDatabase, PublicProperty } from "@saas/contracts/databases";
import { KeeperError } from "@saas/sdk";
import { useFrame } from "@/components/app/frame-context";
import { cachedTreePages } from "@/components/pages/use-pages";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import {
  RUN_WORDS,
  actionWords,
  canBecome,
  canRetry,
  hasPullRequests,
  conditionProperties,
  draftOf,
  insertAt,
  messageTokens,
  newAction,
  newDraft,
  redefines,
  runDetail,
  settableProperties,
  statusLine,
  suggestedName,
  toInput,
  triggerProperties,
  unsettled,
  type AutomationDraft,
} from "@/lib/automations";
import { cn } from "@/lib/cn";
import { qk } from "@/lib/query-keys";
import { formatAgo } from "@/lib/relative-time";
import { useSession } from "@/lib/session";
import { useProfile } from "@/lib/use-account";
import { FilterBuilder, RemoveButton, selectClass } from "./filter-builder";
import { useDatabase } from "./use-database";
import { GITHUB_PR_STATES, GITHUB_STATE_PROPERTY } from "@saas/contracts/github";
import { GITHUB_STATE_WORDS } from "@/lib/github-links";

type Members = ReadonlyArray<{ id: string; name: string }>;
type People = ReadonlyMap<string, string>;

interface Shared {
  orgId: string;
  database: PublicDatabase;
  members: Members;
  people: People;
}

/** While a run waits or goes on, how often the list and the log are read again. */
const REFRESH_MS = 5_000;

function reason(error: unknown, fallback: string): string {
  return error instanceof KeeperError && (error.status === 422 || error.status === 409) && error.message ? firstDetail(error) : fallback;
}

/** A refused field's own words, which say more than "validation failed". */
function firstDetail(error: KeeperError): string {
  const fields = (error.details as { fields?: Record<string, string[]> }).fields;
  return (fields ? Object.values(fields).flat()[0] : undefined) ?? error.message;
}

export function AutomationsButton({ className, ...shared }: Shared & { className: string }) {
  const { guest } = useFrame();
  const [listOpen, setListOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<PublicAutomation | "new" | null>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const opening = React.useRef(false);
  // Automations are the workspace's: a guest who can edit this database has none.
  if (guest) return null;
  return (
    <>
      <Popover open={listOpen} onOpenChange={setListOpen}>
        <Tooltip label="Automations">
          <PopoverTrigger asChild>
            <button ref={trigger} type="button" aria-label="Automations" className={cn(className, shared.database.automations?.some((a) => a.enabled) && "text-foreground")}>
              <Zap className="h-4 w-4" aria-hidden />
            </button>
          </PopoverTrigger>
        </Tooltip>
        <PopoverContent
          align="end"
          className="w-[min(380px,calc(100vw-16px))] p-1"
          onCloseAutoFocus={(e) => {
            // The dialog has the focus now; giving it back to the button would take it from there.
            if (opening.current) e.preventDefault();
            opening.current = false;
          }}
        >
          <AutomationList
            {...shared}
            onOpen={(a) => {
              opening.current = true;
              setListOpen(false);
              setEditing(a);
            }}
          />
        </PopoverContent>
      </Popover>
      {editing ? (
        <AutomationDialog
          {...shared}
          automation={editing === "new" ? null : editing}
          onClose={() => {
            setEditing(null);
            // The popover that opened it is gone, so focus goes back to its button.
            requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      ) : null}
    </>
  );
}

function useAutomations(orgId: string, databaseId: string) {
  const { client } = useSession();
  return useQuery<PublicAutomation[]>({
    queryKey: qk.automations(orgId, databaseId),
    queryFn: async () => (await client.databases.listAutomations(orgId, databaseId)).automations,
    refetchInterval: (q) => (unsettled((q.state.data ?? []).map((a) => a.lastRunStatus)) ? REFRESH_MS : false),
  });
}

/** Reads the list again, and the database, whose summary lights the ⚡. */
function useRefresh(orgId: string, databaseId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["databases", orgId, databaseId], exact: true });
    return qc.invalidateQueries({ queryKey: qk.automations(orgId, databaseId) });
  };
}

function AutomationList({ orgId, database, onOpen }: Shared & { onOpen: (a: PublicAutomation | "new") => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const refresh = useRefresh(orgId, database.id);
  const list = useAutomations(orgId, database.id);
  const turn = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => client.databases.updateAutomation(orgId, database.id, id, { enabled }),
    onError: (error, { enabled }) => toast(reason(error, enabled ? "Couldn't turn it on" : "Couldn't turn it off")),
    onSettled: () => refresh(),
  });
  const automations = list.data ?? [];
  return (
    <div className="text-sm">
      {list.isLoading ? (
        <p className="px-2 py-1.5 text-faint">Loading…</p>
      ) : list.isError ? (
        <p className="px-2 py-1.5 text-faint">Couldn&apos;t load the automations.</p>
      ) : automations.length === 0 ? (
        <p className="px-2 py-1.5 text-faint">No automations</p>
      ) : (
        <ul aria-label="Automations" className="max-h-[50vh] overflow-y-auto">
          {automations.map((a) => {
            const pending = turn.isPending && turn.variables.id === a.id;
            const enabled = pending ? turn.variables.enabled : a.enabled;
            return (
              <li key={a.id} className="flex items-center gap-2 rounded-sm pr-2 hover:bg-hover">
                <button type="button" onClick={() => onOpen(a)} className="min-w-0 flex-1 rounded-sm px-2 py-1.5 text-left">
                  <span className="block truncate text-foreground">{a.name}</span>
                  <span className="block text-xs text-muted-foreground">{statusLine(a, formatAgo)}</span>
                </button>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={`${a.name}: on`}
                  checked={enabled}
                  disabled={pending}
                  onChange={(e) => turn.mutate({ id: a.id, enabled: e.target.checked })}
                  className="ink-switch"
                />
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" onClick={() => onOpen("new")} className="mt-1 flex h-8 w-full items-center gap-1.5 rounded-sm px-2 text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10">
        <Plus className="h-4 w-4" aria-hidden />
        New automation
      </button>
    </div>
  );
}

function AutomationDialog({ automation, onClose, ...shared }: Shared & { automation: PublicAutomation | null; onClose: () => void }) {
  const { orgId, database, people, members } = shared;
  const { client } = useSession();
  const { toast } = useToast();
  const refresh = useRefresh(orgId, database.id);
  const me = useProfile(true).data?.id;
  const [draft, setDraft] = React.useState<AutomationDraft>(() => (automation ? draftOf(automation) : newDraft(database.properties)));
  const [problem, setProblem] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const change = (next: Partial<AutomationDraft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setProblem(null);
  };
  const conditions = React.useMemo(() => ({ ...database, properties: conditionProperties(database.properties) }), [database]);

  const save = useMutation({
    mutationFn: (input: AutomationInput) =>
      automation
        ? // Only a changed rule is sent as one: renaming doesn't change who it runs as.
          client.databases.updateAutomation(orgId, database.id, automation.id, redefines(automation, input) ? input : { name: input.name })
        : client.databases.createAutomation(orgId, database.id, input),
    onSuccess: () => {
      void refresh();
      onClose();
    },
    onError: (error) => setProblem(reason(error, "Couldn't save it. Try again.")),
  });
  const submit = () => {
    const read = toInput(draft, database, people);
    if (read.ok) save.mutate(read.input);
    else setProblem(read.problem);
  };

  const built = toInput(draft, database, people);
  const mine = !automation || (built.ok && redefines(automation, built.input)) || automation.author === me;
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-[640px]">
        <DialogTitle>{automation ? "Automation" : "New automation"}</DialogTitle>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="flex min-w-0 flex-col gap-4 text-sm"
        >
          <input
            aria-label="Name"
            value={draft.name}
            maxLength={AUTOMATION_LIMITS.name}
            placeholder={suggestedName(draft, database.properties, people)}
            onChange={(e) => change({ name: e.target.value })}
            className={cn(selectClass, "w-full px-2 touch:h-10")}
          />
          <Block title="When">
            {draft.triggers.map((t, i) => (
              <TriggerLine
                key={i}
                first={i === 0}
                trigger={t}
                {...shared}
                onChange={(next) => change({ triggers: draft.triggers.map((x, j) => (j === i ? next : x)) })}
                onRemove={draft.triggers.length > 1 ? () => change({ triggers: draft.triggers.filter((_, j) => j !== i) }) : undefined}
              />
            ))}
            {draft.triggers.length < AUTOMATION_LIMITS.triggers ? (
              <AddLine onClick={() => change({ triggers: [...draft.triggers, { type: "row.created" }] })}>Or when</AddLine>
            ) : null}
          </Block>
          <Block title="If">
            <FilterBuilder database={conditions} editable members={members} model={draft.filter} onSave={() => undefined} onDraft={(filter) => change({ filter })} />
          </Block>
          <Block title="Then">
            {draft.actions.map((a, i) => (
              <div key={i} role="group" aria-label={actionWords(a, database.properties, people)} className="mb-2 flex items-start gap-1">
                <div className="min-w-0 flex-1">
                  <ActionLine action={a} {...shared} onChange={(next) => change({ actions: draft.actions.map((x, j) => (j === i ? next : x)) })} />
                </div>
                <RemoveButton onClick={() => change({ actions: draft.actions.filter((_, j) => j !== i) })} />
              </div>
            ))}
            {draft.actions.length < AUTOMATION_LIMITS.actions ? <AddAction onAdd={(type) => change({ actions: [...draft.actions, newAction(type, database.properties)] })} /> : null}
          </Block>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">Runs as {mine ? "you" : (people.get(automation!.author) ?? "someone who left")}</span>
            {automation ? (
              <Button variant="quiet" onClick={() => setDeleting(true)}>
                Delete
              </Button>
            ) : null}
            <Button type="submit" loading={save.isPending}>
              Save
            </Button>
          </div>
          {problem ? (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          ) : null}
        </form>
        {automation ? <RunLog orgId={orgId} database={database} automation={automation} /> : null}
        {automation ? (
          <ConfirmDialog
            open={deleting}
            onOpenChange={setDeleting}
            title={`Delete ${automation.name}?`}
            description="Its run log goes with it. This can't be undone."
            confirmLabel="Delete"
            onConfirm={async () => {
              try {
                await client.databases.deleteAutomation(orgId, database.id, automation.id);
                void refresh();
                onClose();
              } catch {
                toast("Couldn't delete it");
              }
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1 font-medium text-foreground">{title}</legend>
      {children}
    </fieldset>
  );
}

function AddLine({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex h-8 w-fit items-center gap-1.5 rounded-sm px-1 text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10">
      <Plus className="h-4 w-4" aria-hidden />
      {children}
    </button>
  );
}

// ── When ──────────────────────────────────────────────────────────────────

function TriggerLine({ trigger, first, database, members, onChange, onRemove }: Shared & { trigger: AutomationTrigger; first: boolean; onChange: (t: AutomationTrigger) => void; onRemove: (() => void) | undefined }) {
  const properties = triggerProperties(database.properties);
  const property = trigger.type === "property.changed" ? properties.find((p) => p.id === trigger.propertyId) : undefined;
  const github = trigger.type === "property.changed" && trigger.propertyId === GITHUB_STATE_PROPERTY;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {first ? null : <span className="w-6 text-xs text-faint">or</span>}
      <select
        aria-label="When"
        value={trigger.type === "row.created" ? "row.created" : trigger.propertyId}
        onChange={(e) => onChange(
            e.target.value === "row.created"
              ? { type: "row.created" }
              : { type: "property.changed", propertyId: e.target.value, ...(e.target.value === GITHUB_STATE_PROPERTY ? { to: "merged" } : {}) },
          )}
        className={cn(selectClass, "max-w-full")}
      >
        <option value="row.created">A row is added</option>
        {hasPullRequests(database.properties) || github ? <option value={GITHUB_STATE_PROPERTY}>Its GitHub pull request</option> : null}
        {trigger.type === "property.changed" && !property && !github ? <option value={trigger.propertyId}>A deleted property</option> : null}
        {properties.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {github && trigger.type === "property.changed" ? (
        <select
          aria-label="Change"
          value={(trigger.to as string | undefined) ?? "any"}
          onChange={(e) => onChange({ type: "property.changed", propertyId: GITHUB_STATE_PROPERTY, ...(e.target.value === "any" ? {} : { to: e.target.value }) })}
          className={selectClass}
        >
          <option value="any">changes</option>
          {GITHUB_PR_STATES.map((s) => (
            <option key={s} value={s}>
              becomes {GITHUB_STATE_WORDS[s].toLowerCase()}
            </option>
          ))}
        </select>
      ) : null}
      {trigger.type === "property.changed" && property ? (
        <>
          <select
            aria-label="Change"
            value={trigger.to === undefined ? "any" : trigger.to === null ? "empty" : "to"}
            onChange={(e) => {
              const base = { type: "property.changed" as const, propertyId: property.id };
              onChange(e.target.value === "any" ? base : { ...base, to: e.target.value === "empty" ? null : startingValue(property) });
            }}
            className={selectClass}
          >
            <option value="any">changes</option>
            {canBecome(property.type) ? <option value="to">becomes</option> : null}
            {property.type !== "checkbox" ? <option value="empty">is cleared</option> : null}
          </select>
          {trigger.to !== undefined && trigger.to !== null ? (
            <ValueField property={property} value={trigger.to} members={members} label={`${property.name} becomes`} onChange={(to) => onChange({ ...trigger, to: (to ?? startingValue(property)) as PropertyValue })} />
          ) : null}
        </>
      ) : null}
      {onRemove ? <RemoveButton onClick={onRemove} className="ml-auto" /> : null}
    </div>
  );
}

/** What a value starts as, so its field has something to show. */
function startingValue(p: PublicProperty): PropertyValue {
  switch (p.type) {
    case "checkbox":
      return true;
    case "number":
      return 0;
    case "select":
    case "status":
      return p.config.options?.[0]?.id ?? "";
    case "multi_select":
      return p.config.options?.[0] ? [p.config.options[0].id] : [];
    case "date":
      return { start: new Date().toISOString().slice(0, 10) };
    case "person":
      return [];
    default:
      return "";
  }
}

// ── Values ────────────────────────────────────────────────────────────────

/** One property's value. With `tokens`, also what is only known when it runs: today, whoever changed the row. */
function ValueField({ property, value, members, tokens = false, label, onChange }: { property: PublicProperty; value: ActionValue; members: Members; tokens?: boolean; label: string; onChange: (v: ActionValue | undefined) => void }) {
  const options = property.config.options ?? [];
  switch (property.type) {
    case "checkbox":
      return (
        <select aria-label={label} value={value === false ? "false" : "true"} onChange={(e) => onChange(e.target.value === "true")} className={selectClass}>
          <option value="true">checked</option>
          <option value="false">unchecked</option>
        </select>
      );
    case "select":
    case "status":
      return (
        <select aria-label={label} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} className={cn(selectClass, "max-w-[12rem]")}>
          {options.some((o) => o.id === value) ? null : <option value="">Choose…</option>}
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      );
    case "multi_select":
      return <ChoiceMenu label={label} choices={options} chosen={Array.isArray(value) ? (value as string[]) : []} onChange={onChange} />;
    case "person":
      return (
        <ChoiceMenu
          label={label}
          choices={tokens ? [{ id: TRIGGER_ACTOR_TOKEN, name: "Whoever changed it" }, ...members] : members}
          chosen={Array.isArray(value) ? (value as string[]) : typeof value === "string" && value ? [value] : []}
          onChange={onChange}
        />
      );
    case "date": {
      const fixed = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as DateValue).start.slice(0, 10) : "";
      const kind = value === "@today" || value === "@now" ? value : "date";
      return (
        <>
          {tokens ? (
            <select
              aria-label={label}
              value={kind}
              onChange={(e) => onChange(e.target.value === "date" ? startingValue(property) : (e.target.value as "@today" | "@now"))}
              className={selectClass}
            >
              <option value="@today">today</option>
              <option value="@now">now</option>
              <option value="date">a date</option>
            </select>
          ) : null}
          {kind === "date" ? <input type="date" aria-label={tokens ? `${label}, date` : label} value={fixed} onChange={(e) => e.target.value && onChange({ start: e.target.value })} className={selectClass} /> : null}
        </>
      );
    }
    case "number":
      return (
        <input type="number" step="any" aria-label={label} defaultValue={typeof value === "number" ? String(value) : ""} onChange={(e) => e.target.value !== "" && onChange(Number(e.target.value))} className={cn(selectClass, "w-28")} />
      );
    default:
      return <input aria-label={label} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} className={cn(selectClass, "w-44 max-w-full px-2")} />;
  }
}

function ChoiceMenu({ label, choices, chosen, onChange }: { label: string; choices: Members; chosen: string[]; onChange: (ids: string[]) => void }) {
  const names = chosen.map((id) => choices.find((c) => c.id === id)?.name ?? "Someone");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`${label}: ${names.join(", ") || "nothing chosen"}`} className={cn(selectClass, "max-w-[14rem] truncate px-2 text-left")}>
          {names.join(", ") || "Choose…"}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-64 w-56 overflow-y-auto">
        {choices.map((c) => (
          <DropdownMenuItem
            key={c.id}
            role="menuitemcheckbox"
            aria-checked={chosen.includes(c.id)}
            onSelect={(e) => {
              e.preventDefault();
              onChange(chosen.includes(c.id) ? chosen.filter((x) => x !== c.id) : [...chosen, c.id]);
            }}
          >
            <span className={cn("w-4", !chosen.includes(c.id) && "invisible")} aria-hidden>
              ✓
            </span>
            {c.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "Completed on to today": a line per value set, and a menu for another. */
function ValueLines({ properties, values, members, onChange }: { properties: readonly PublicProperty[]; values: Record<string, ActionValue>; members: Members; onChange: (v: Record<string, ActionValue>) => void }) {
  const settable = settableProperties(properties);
  const free = settable.filter((p) => !(p.id in values));
  const without = (id: string) => Object.fromEntries(Object.entries(values).filter(([k]) => k !== id));
  const add = (id: string) => {
    const p = settable.find((x) => x.id === id);
    onChange({ ...values, [id]: p?.type === "date" ? "@today" : p ? startingValue(p) : "" });
  };
  return (
    <>
      {Object.entries(values).map(([id, v]) => {
        const p = settable.find((x) => x.id === id);
        const name = id === TITLE_KEY ? "Name" : (p?.name ?? "A deleted property");
        return (
          <div key={id} className="flex flex-wrap items-center gap-1 pl-3">
            <span className="max-w-[10rem] truncate">{name}</span>
            <span className="text-muted-foreground">to</span>
            {id === TITLE_KEY ? (
              <input aria-label="Name" value={typeof v === "string" ? v : ""} onChange={(e) => onChange({ ...values, [id]: e.target.value })} className={cn(selectClass, "w-44 max-w-full px-2")} />
            ) : p && v === null ? (
              <span className="text-muted-foreground">empty</span>
            ) : p ? (
              <ValueField property={p} value={v} members={members} tokens label={`Set ${name} to`} onChange={(next) => next !== undefined && onChange({ ...values, [id]: next })} />
            ) : null}
            <span className="inline-flex shrink-0 items-center">
              {p && p.type !== "checkbox" ? (
                <button type="button" onClick={() => onChange({ ...values, [id]: v === null ? (p.type === "date" ? "@today" : startingValue(p)) : null })} className="h-7 rounded-sm px-1 text-xs text-muted-foreground hover:bg-hover hover:text-foreground">
                  {v === null ? "Set a value" : "Clear it"}
                </button>
              ) : null}
              <button type="button" aria-label={`Don't set ${name}`} onClick={() => onChange(without(id))} className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground">
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </span>
          </div>
        );
      })}
      {free.length > 0 || !(TITLE_KEY in values) ? (
        <select aria-label="Add a property to set" value="" onChange={(e) => e.target.value && add(e.target.value)} className={cn(selectClass, "ml-3 w-fit max-w-[calc(100%-12px)] text-muted-foreground")}>
          <option value="">Choose a property…</option>
          {TITLE_KEY in values ? null : <option value={TITLE_KEY}>Name</option>}
          {free.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      ) : null}
    </>
  );
}

// ── Then ──────────────────────────────────────────────────────────────────

const ACTION_LABELS: Record<AutomationAction["type"], string> = { set_values: "Set values", notify: "Notify", slack: "Post to Slack", add_row: "Add a row", emit_event: "Send an event to webhooks" };

function AddAction({ onAdd }: { onAdd: (type: AutomationAction["type"]) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="flex h-8 w-fit items-center gap-1.5 rounded-sm px-1 text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10">
          <Plus className="h-4 w-4" aria-hidden />
          Add an action
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {(Object.keys(ACTION_LABELS) as AutomationAction["type"][]).map((type) => (
          <DropdownMenuItem key={type} onSelect={() => onAdd(type)}>
            {ACTION_LABELS[type]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ActionLine({ action, onChange, ...shared }: Shared & { action: AutomationAction; onChange: (a: AutomationAction) => void }) {
  switch (action.type) {
    case "set_values":
      return <SetValues action={action} onChange={onChange} {...shared} />;
    case "add_row":
      return <AddRow action={action} onChange={onChange} {...shared} />;
    case "notify":
      return <Notify action={action} onChange={onChange} {...shared} />;
    case "slack":
      return <PostToSlack action={action} onChange={onChange} {...shared} />;
    case "emit_event":
      return (
        <div className="flex flex-wrap items-center gap-1">
          <span>Send the event</span>
          <input aria-label="Event name" value={action.label} maxLength={AUTOMATION_LIMITS.label} onChange={(e) => onChange({ ...action, label: e.target.value })} className={cn(selectClass, "w-44 max-w-full px-2")} />
        </div>
      );
  }
}

function SetValues({ orgId, database, members, action, onChange }: Shared & { action: Extract<AutomationAction, { type: "set_values" }>; onChange: (a: AutomationAction) => void }) {
  const relations = database.properties.filter((p) => p.type === "relation" && p.config.targetDatabaseId);
  const through = relations.find((p) => p.id === action.through);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1">
        <span>Set</span>
        {relations.length > 0 || action.through ? (
          <select
            aria-label="Set values on"
            value={action.through ?? ""}
            // The properties are another database's, so what was chosen no longer fits.
            onChange={(e) => onChange({ type: "set_values", values: {}, ...(e.target.value ? { through: e.target.value } : {}) })}
            className={cn(selectClass, "max-w-full")}
          >
            <option value="">on this row</option>
            {action.through && !through ? <option value={action.through}>on the rows in a deleted property</option> : null}
            {relations.map((p) => (
              <option key={p.id} value={p.id}>
                on the rows in {p.name}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      {through ? (
        <OtherValues orgId={orgId} databaseId={through.config.targetDatabaseId!} values={action.values} members={members} onChange={(values) => onChange({ ...action, values })} />
      ) : action.through ? null : (
        <ValueLines properties={database.properties} values={action.values} members={members} onChange={(values) => onChange({ ...action, values })} />
      )}
    </div>
  );
}

/** Values for rows of another database, whose properties are read first. */
function OtherValues({ orgId, databaseId, ...rest }: { orgId: string; databaseId: string; values: Record<string, ActionValue>; members: Members; onChange: (v: Record<string, ActionValue>) => void }) {
  const db = useDatabase(orgId, databaseId);
  if (db.isError) return <p className="text-faint">You can&apos;t open that database.</p>;
  if (!db.data) return <p className="text-faint">Loading…</p>;
  return <ValueLines properties={db.data.properties} {...rest} />;
}

function AddRow({ orgId, database, members, action, onChange }: Shared & { action: Extract<AutomationAction, { type: "add_row" }>; onChange: (a: AutomationAction) => void }) {
  const qc = useQueryClient();
  const known = cachedTreePages(qc, orgId).filter((p) => p.kind === "database" && p.id !== database.id);
  const databases = [{ id: database.id, title: `${database.title || "Untitled"} (this one)` }, ...known.map((p) => ({ id: p.id, title: p.title || "Untitled" }))];
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1">
        <span>Add a row to</span>
        <select aria-label="Database" value={action.databaseId} onChange={(e) => onChange({ ...action, databaseId: e.target.value, values: {} })} className={cn(selectClass, "max-w-full")}>
          <option value="">Choose a database…</option>
          {action.databaseId && !databases.some((d) => d.id === action.databaseId) ? <OtherDatabase orgId={orgId} databaseId={action.databaseId} /> : null}
          {databases.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
      </div>
      {action.databaseId ? <OtherValues orgId={orgId} databaseId={action.databaseId} values={action.values} members={members} onChange={(values) => onChange({ ...action, values })} /> : null}
    </div>
  );
}

/** The chosen database when the page tree hasn't been opened as far as it. */
function OtherDatabase({ orgId, databaseId }: { orgId: string; databaseId: string }) {
  const db = useDatabase(orgId, databaseId);
  return <option value={databaseId}>{db.data ? db.data.title || "Untitled" : "Another database"}</option>;
}

function Notify({ database, members, action, onChange }: Shared & { action: Extract<AutomationAction, { type: "notify" }>; onChange: (a: AutomationAction) => void }) {
  const persons = database.properties.filter((p) => p.type === "person");
  const userIds = action.to.userIds ?? [];
  // One choice of people: whoever a person property names, and members by name. A rule holds one property, so another replaces it.
  const chosen = [...(action.to.personPropertyId ? [action.to.personPropertyId] : []), ...userIds];
  const pick = (ids: string[]) => {
    const property = ids.filter((id) => !id.startsWith("usr_")).at(-1);
    const users = ids.filter((id) => id.startsWith("usr_")).slice(0, AUTOMATION_LIMITS.userIds);
    onChange({ ...action, to: { ...(property ? { personPropertyId: property } : {}), ...(users.length ? { userIds: users } : {}) } });
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1">
        <span>Notify</span>
        <ChoiceMenu label="Notify" choices={[...persons, ...members]} chosen={chosen} onChange={pick} />
      </div>
      <MessageField database={database} message={action.message} onChange={(message) => onChange({ ...action, message })} />
    </div>
  );
}

/** What a message says, with a menu for the row's values. */
function MessageField({ database, message, onChange }: { database: PublicDatabase; message: string; onChange: (message: string) => void }) {
  const box = React.useRef<HTMLTextAreaElement>(null);
  const insert = (token: string) => {
    const el = box.current;
    const next = insertAt(message, token, el?.selectionStart ?? message.length, el?.selectionEnd ?? message.length);
    onChange(next.text);
    // After the menu gives focus back and the text is in the box.
    setTimeout(() => {
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    }, 0);
  };
  return (
    <>
      <textarea ref={box} aria-label="Message" rows={2} maxLength={AUTOMATION_LIMITS.message} value={message} onChange={(e) => onChange(e.target.value)} className="w-full resize-y rounded-sm bg-hover px-2 py-1.5 text-sm outline-none" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="h-7 w-fit rounded-sm px-1 text-xs text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10">
            Insert a value
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-64 w-56 overflow-y-auto" onCloseAutoFocus={(e) => e.preventDefault()}>
          {messageTokens(database.properties).map((t) => (
            <DropdownMenuItem key={t.token} onSelect={() => insert(t.token)}>
              {t.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/** The workspace's channels: none can be added here, since a URL is a manager's to give. */
function useSlackChannels(orgId: string) {
  const { client } = useSession();
  return useQuery({ queryKey: qk.slackDestinations(orgId), queryFn: async () => (await client.slack.list(orgId)).destinations });
}

function PostToSlack({ orgId, database, action, onChange }: Shared & { action: Extract<AutomationAction, { type: "slack" }>; onChange: (a: AutomationAction) => void }) {
  const query = useSlackChannels(orgId);
  const channels = query.data ?? [];
  const chosen = channels.find((c) => c.id === action.destinationId);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1">
        <span>Post to</span>
        <select aria-label="Slack channel" value={action.destinationId} onChange={(e) => onChange({ ...action, destinationId: e.target.value })} className={cn(selectClass, "max-w-full")}>
          <option value="">Choose a channel…</option>
          {action.destinationId && !chosen ? <option value={action.destinationId}>{query.data ? "A removed channel" : query.isError ? "A channel" : "Loading…"}</option> : null}
          {channels.map((c) => (
            <option key={c.id} value={c.id} disabled={!c.enabled && c.id !== action.destinationId}>
              {c.enabled ? c.name : `${c.name} (off)`}
            </option>
          ))}
        </select>
      </div>
      {query.isError ? <p className="text-faint">Couldn&apos;t load the channels.</p> : null}
      {query.data && channels.length === 0 ? <p className="text-faint">An owner or admin adds channels in Settings → Integrations.</p> : null}
      <MessageField database={database} message={action.message} onChange={(message) => onChange({ ...action, message })} />
    </div>
  );
}

// ── Runs ──────────────────────────────────────────────────────────────────

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function RunLog({ orgId, database, automation }: { orgId: string; database: PublicDatabase; automation: PublicAutomation }) {
  const { client } = useSession();
  const { toast } = useToast();
  const refresh = useRefresh(orgId, database.id);
  const log = useQuery({
    queryKey: qk.automationRuns(orgId, database.id, automation.id),
    queryFn: async () => (await client.databases.listAutomationRuns(orgId, database.id, automation.id, { limit: 25 })).runs,
    refetchInterval: (q) => (unsettled((q.state.data ?? []).map((r) => r.status)) ? REFRESH_MS : false),
  });
  const retry = useMutation({
    mutationFn: (runId: string) => client.databases.retryAutomationRun(orgId, database.id, automation.id, runId),
    onError: (error) => toast(reason(error, "Couldn't run it again")),
    // The runs' key is under the list's, so this reads both again.
    onSettled: () => refresh(),
  });
  return (
    <section aria-label="Runs" className="min-w-0 border-t pt-3 text-sm">
      <h3 className="mb-1 font-medium text-foreground">Runs</h3>
      {log.isLoading ? (
        <p className="text-faint">Loading…</p>
      ) : log.isError ? (
        <p className="text-faint">Couldn&apos;t load the runs.</p>
      ) : (log.data ?? []).length === 0 ? (
        <p className="text-faint">No runs yet</p>
      ) : (
        <ul className="divide-y divide-border/70">
          {(log.data ?? []).map((run) => {
            const detail = runDetail(run, clock);
            return (
              <li key={run.id} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{run.row ? run.row.title || "Untitled" : "A row you can't open"}</span>
                  <span className="block text-xs text-muted-foreground">
                    <time dateTime={run.createdAt}>{formatAgo(run.createdAt)}</time>
                    {" · "}
                    <span className={cn(run.status === "failed" && "text-destructive")}>{RUN_WORDS[run.status]}</span>
                  </span>
                  {detail ? <span className="block break-words text-xs text-muted-foreground">{detail}</span> : null}
                </span>
                {canRetry(run) ? (
                  <Button variant="secondary" size="sm" disabled={retry.isPending} aria-label={`Retry ${run.row?.title || "this run"}`} onClick={() => retry.mutate(run.id)}>
                    Retry
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
