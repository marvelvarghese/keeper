"use client";

// KA-4: making (and editing) the properties that need a config.
// - Relation: pick a database, "Limit: 1 page / No limit", "Show on <db>".
// - Rollup: three selects in one row: relation, property, calculate.
// - Formula: a monospace editor coloured by the package's tokenizer, the
//   properties on the left (click inserts prop("Name")), the functions with
//   one-line signatures, and the first row's result under it as you type.
//   An error shows under the editor with its column underlined.

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  PropertyType,
  PublicDatabase,
  PublicProperty,
  PublicView,
  RollupFunction,
} from "@saas/contracts/databases";
import { CATALOG, tokenize, type HighlightKind } from "@saas/formula";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/cn";
import {
  formulaSchema,
  previewFormula,
  ROLLUP_LABELS,
  rollupFunctionsFor,
} from "@/lib/database-computed";
import { CellContext } from "./computed-cells";
import { useDatabase, type useDatabaseActions } from "./use-database";

export type ConfiguredType = Extract<
  PropertyType,
  "relation" | "rollup" | "formula"
>;

export interface PropertyDialogProps {
  orgId: string;
  database: PublicDatabase;
  view?: PublicView | undefined;
  actions: ReturnType<typeof useDatabaseActions>;
  type: ConfiguredType | null;
  /** The property being edited (a rollup or formula); a new one when absent. */
  editing?: PublicProperty | undefined;
  onClose: () => void;
}

const TITLE: Record<ConfiguredType, string> = {
  relation: "New relation",
  rollup: "New rollup",
  formula: "Formula",
};
const field =
  "h-8 w-full rounded-sm bg-hover px-2 text-sm outline-none placeholder:text-faint";
const label = "text-xs text-faint";

export function PropertyDialog(props: PropertyDialogProps) {
  const { type, onClose } = props;
  return (
    <Dialog
      open={type !== null}
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <DialogContent
        className={type === "formula" ? "max-w-[760px]" : "max-w-[440px]"}
      >
        {type ? (
          <DialogTitle>
            {props.editing ? `Edit ${props.editing.name}` : TITLE[type]}
          </DialogTitle>
        ) : null}
        {type === "relation" ? <RelationForm {...props} /> : null}
        {type === "rollup" ? <RollupForm {...props} /> : null}
        {type === "formula" ? <FormulaForm {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function save(
  props: PropertyDialogProps,
  name: string,
  type: ConfiguredType,
  config: Record<string, unknown>,
) {
  const { actions, view, editing, onClose } = props;
  if (editing) {
    actions.updateProperty.mutate(
      {
        propertyId: editing.id,
        ...(name !== editing.name ? { name } : {}),
        config: config as never,
      },
      { onSuccess: onClose },
    );
  } else {
    actions.addProperty.mutate(
      {
        name,
        type,
        config: config as never,
        ...(view ? { viewId: view.id, visible: view.config.visible } : {}),
      },
      { onSuccess: onClose },
    );
  }
}

function Footer({
  disabled,
  onSave,
  busy,
}: {
  disabled: boolean;
  onSave: () => void;
  busy: boolean;
}) {
  return (
    <DialogFooter>
      <button
        type="button"
        disabled={disabled || busy}
        onClick={onSave}
        className="h-8 rounded-sm bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50"
      >
        Done
      </button>
    </DialogFooter>
  );
}

// ── Relation ────────────────────────────────────────────────

function RelationForm(props: PropertyDialogProps) {
  const { orgId, database, actions } = props;
  const { client } = useSession();
  const [query, setQuery] = React.useState("");
  const [target, setTarget] = React.useState<{
    id: string;
    title: string;
  } | null>(null);
  const [name, setName] = React.useState("");
  const [limit, setLimit] = React.useState<"one" | "many">("many");
  const [twoWay, setTwoWay] = React.useState(true);
  const q = query.trim();
  const results = useQuery({
    queryKey: ["pages", orgId, "database-search", q],
    enabled: q.length > 0,
    staleTime: 10_000,
    queryFn: async () =>
      (await client.pages.search(orgId, q)).results
        .map((r) => r.page)
        .filter((p) => p.kind === "database"),
  });
  const self = target?.id === database.id;
  const options = [
    { id: database.id, title: database.title || "Untitled" },
    ...(results.data ?? [])
      .filter((p) => p.id !== database.id)
      .map((p) => ({ id: p.id, title: p.title || "Untitled" })),
  ];
  const shown = q
    ? options.filter(
        (o) =>
          o.id !== database.id ||
          o.title.toLowerCase().includes(q.toLowerCase()),
      )
    : options;
  return (
    <div className="grid gap-3">
      {target ? (
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="truncate">To {target.title}</span>
          <button
            type="button"
            className="text-xs text-faint hover:text-foreground"
            onClick={() => setTarget(null)}
          >
            Change
          </button>
        </div>
      ) : (
        <div>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search for a database"
            aria-label="Search for a database"
            className={field}
          />
          <ul className="mt-1 max-h-48 overflow-y-auto">
            {shown.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  onClick={() => {
                    setTarget(o);
                    if (!name) setName(o.title);
                  }}
                  className="flex h-8 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover"
                >
                  <span className="truncate">{o.title}</span>
                  {o.id === database.id ? (
                    <span className="ml-auto text-xs text-faint">
                      This database
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="grid gap-1">
        <span className={label}>Name</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={field}
        />
      </label>
      <div className="flex items-center justify-between text-sm">
        <span>Limit</span>
        <div className="flex gap-1">
          {(["one", "many"] as const).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={limit === l}
              onClick={() => setLimit(l)}
              className={cn(
                "h-7 rounded-sm px-2 text-sm",
                limit === l ? "bg-selected" : "hover:bg-hover",
              )}
            >
              {l === "one" ? "1 page" : "No limit"}
            </button>
          ))}
        </div>
      </div>
      <label
        className={cn(
          "flex items-center justify-between text-sm",
          self && "opacity-50",
        )}
      >
        <span className="truncate">
          Show on {target && !self ? target.title : "the other database"}
        </span>
        <input
          type="checkbox"
          disabled={self}
          checked={twoWay && !self}
          onChange={(e) => setTwoWay(e.target.checked)}
        />
      </label>
      <Footer
        busy={actions.addProperty.isPending}
        disabled={!target || !name.trim()}
        onSave={() =>
          save(props, name.trim(), "relation", {
            targetDatabaseId: target!.id,
            twoWay: twoWay && !self,
            limit,
          })
        }
      />
    </div>
  );
}

// ── Rollup ──────────────────────────────────────────────────

function RollupForm(props: PropertyDialogProps) {
  const { orgId, database, actions, editing } = props;
  const relations = database.properties.filter((p) => p.type === "relation");
  const [name, setName] = React.useState(editing?.name ?? "Rollup");
  const [relationId, setRelationId] = React.useState(
    editing?.config.relationPropertyId ?? relations[0]?.id ?? "",
  );
  const relation = relations.find((p) => p.id === relationId);
  const related = useDatabase(orgId, relation?.config.targetDatabaseId ?? "");
  const [targetId, setTargetId] = React.useState(
    editing?.config.targetPropertyId ?? "title",
  );
  const target =
    targetId === "title"
      ? null
      : (related.data?.properties.find((p) => p.id === targetId) ?? null);
  const fns = rollupFunctionsFor(target);
  const [fn, setFn] = React.useState<RollupFunction>(
    editing?.config.fn ?? "count",
  );
  const fnOk = fns.includes(fn);
  if (relations.length === 0)
    return <p className="text-sm text-faint">Add a relation first.</p>;
  return (
    <div className="grid gap-3">
      <label className="grid gap-1">
        <span className={label}>Name</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={field}
        />
      </label>
      <div className="grid grid-cols-3 gap-2">
        <label className="grid gap-1">
          <span className={label}>Relation</span>
          <select
            value={relationId}
            onChange={(e) => {
              setRelationId(e.target.value);
              setTargetId("title");
            }}
            className={field}
          >
            {relations.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          <span className={label}>Property</span>
          <select
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
            className={field}
          >
            <option value="title">Name</option>
            {(related.data?.properties ?? [])
              .filter((p) => !(p.type === "formula" && p.config.volatile))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <label className="grid gap-1">
          <span className={label}>Calculate</span>
          <select
            value={fnOk ? fn : fns[0]}
            onChange={(e) => setFn(e.target.value as RollupFunction)}
            className={field}
          >
            {ROLLUP_LABELS.filter(([f]) => fns.includes(f)).map(([f, l]) => (
              <option key={f} value={f}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Footer
        busy={actions.addProperty.isPending || actions.updateProperty.isPending}
        disabled={!name.trim() || !relation}
        onSave={() =>
          save(props, name.trim(), "rollup", {
            relationPropertyId: relationId,
            targetPropertyId: targetId,
            fn: fnOk ? fn : fns[0]!,
          })
        }
      />
    </div>
  );
}

// ── Formula ─────────────────────────────────────────────────

const COLOURS: Record<HighlightKind, string> = {
  number: "text-[#5b84b8]",
  string: "text-[#5f9a6e]",
  keyword: "text-[#8a6db5]",
  function: "text-foreground font-medium",
  property: "text-[#d08a4a]",
  operator: "text-muted-foreground",
  punctuation: "text-faint",
  name: "text-foreground",
  error: "text-[#c4555b] underline decoration-wavy",
};

/** The source as coloured spans, the error's column underlined. */
function Highlighted({
  source,
  errorAt,
}: {
  source: string;
  errorAt: number | null;
}) {
  const toks = tokenize(source);
  const out: React.ReactNode[] = [];
  let at = 0;
  toks.forEach((t, i) => {
    if (t.start > at) out.push(source.slice(at, t.start));
    const bad =
      errorAt !== null &&
      errorAt >= t.start &&
      errorAt < Math.max(t.end, t.start + 1);
    out.push(
      <span
        key={i}
        className={cn(
          COLOURS[t.kind],
          bad && "underline decoration-[#c4555b] decoration-wavy",
        )}
      >
        {source.slice(t.start, t.end)}
      </span>,
    );
    at = t.end;
  });
  if (at < source.length) out.push(source.slice(at));
  if (errorAt !== null && errorAt >= source.length)
    out.push(
      <span
        key="end"
        className="underline decoration-[#c4555b] decoration-wavy"
      >
        {" "}
      </span>,
    );
  return <>{out}</>;
}

function FormulaForm(props: PropertyDialogProps) {
  const { database, actions, editing } = props;
  const ctx = React.useContext(CellContext);
  const [name, setName] = React.useState(editing?.name ?? "Formula");
  const [source, setSource] = React.useState(editing?.config.source ?? "");
  const [fnQuery, setFnQuery] = React.useState("");
  const area = React.useRef<HTMLTextAreaElement>(null);
  const firstRow = [...ctx.rows.values()][0] ?? null;
  const preview = React.useMemo(
    () =>
      previewFormula(source, database, firstRow, {
        ...(editing ? { excluding: editing.id } : {}),
        people: ctx.people,
      }),
    [source, database, firstRow, editing, ctx.people],
  );
  const schema = formulaSchema(database, editing?.id);
  const insert = (text: string) => {
    const el = area.current;
    const start = el?.selectionStart ?? source.length;
    const end = el?.selectionEnd ?? source.length;
    const next = source.slice(0, start) + text + source.slice(end);
    setSource(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + text.length, start + text.length);
    });
  };
  const fq = fnQuery.trim().toLowerCase();
  const functions = CATALOG.filter(
    (f) => !fq || f.name.toLowerCase().includes(fq),
  );
  const errorAt = preview.error?.at ?? null;
  return (
    <div className="grid gap-3">
      <label className="grid gap-1">
        <span className={label}>Name</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={field}
        />
      </label>
      <div className="relative rounded-sm bg-hover font-mono text-[13px] leading-5">
        <pre
          aria-hidden
          className="pointer-events-none min-h-[96px] whitespace-pre-wrap break-words px-2 py-1.5"
        >
          <Highlighted source={source} errorAt={errorAt} />
          {"\n"}
        </pre>
        <textarea
          ref={area}
          autoFocus
          spellCheck={false}
          value={source}
          onChange={(e) => setSource(e.target.value)}
          aria-label="Formula"
          placeholder='prop("Status") == "Done"'
          className="absolute inset-0 h-full w-full resize-none bg-transparent px-2 py-1.5 text-transparent caret-foreground outline-none placeholder:text-faint"
        />
      </div>
      <div className="min-h-5 text-sm" aria-live="polite">
        {preview.error ? (
          <span className="text-[#c4555b]">
            {preview.error.message}
            {preview.error.at !== null
              ? ` (column ${preview.error.at + 1})`
              : ""}
          </span>
        ) : preview.resultType ? (
          <span className="text-muted-foreground">
            {firstRow ? (
              <>
                {firstRow.title || "Untitled"}:{" "}
                <span className="text-foreground">
                  {preview.text || "empty"}
                </span>
              </>
            ) : (
              "No rows yet"
            )}
            <span className="ml-2 text-xs text-faint">
              {preview.resultType}
              {preview.volatile
                ? ", uses now(): shown, not sorted or filtered"
                : ""}
            </span>
          </span>
        ) : null}
      </div>
      <div className="grid grid-cols-[180px_1fr] gap-3">
        <ul aria-label="Properties" className="max-h-56 overflow-y-auto">
          {schema.properties.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => insert(`prop(${JSON.stringify(p.name)})`)}
                className="flex h-7 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover"
              >
                <span className="truncate">{p.name}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="grid min-w-0 content-start gap-1">
          <input
            value={fnQuery}
            onChange={(e) => setFnQuery(e.target.value)}
            placeholder="Functions"
            aria-label="Search functions"
            className={field}
          />
          <ul aria-label="Functions" className="max-h-48 overflow-y-auto">
            {functions.map((f) => (
              <li key={f.name}>
                <button
                  type="button"
                  onClick={() => insert(`${f.name}(`)}
                  className="flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left hover:bg-hover"
                >
                  <span className="truncate font-mono text-[12px]">
                    {f.signature}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <Footer
        busy={actions.addProperty.isPending || actions.updateProperty.isPending}
        disabled={
          !name.trim() ||
          !source.trim() ||
          (preview.error !== null && preview.error.at !== null)
        }
        onSave={() => save(props, name.trim(), "formula", { source })}
      />
    </div>
  );
}
