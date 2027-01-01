"use client";

// KD-5: a table cell, which edits in place. Typed values in a field, options
// and people in a small menu, a date in a popover, a checkbox on click, files
// through the row page's upload. Computed values only show.

import * as React from "react";
import { Check, Paperclip, X } from "lucide-react";
import type { PropertyValue, PublicProperty, PublicRow, SelectOption } from "@saas/contracts/databases";
import type { PublicGithubLink } from "@saas/contracts/github";
import { ComputedCell, RelationCell } from "./computed-cells";
import { GithubChip } from "./github-chip";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { useToast } from "@/components/ui/toast";
import { useSession } from "@/lib/session";
import { validateUploadSize } from "@/lib/files";
import { githubWords } from "@/lib/github-links";
import { cn } from "@/lib/cn";
import {
  editText,
  formatValue,
  isComputed,
  isTyped,
  newOption,
  parseInput,
  toggleOption,
} from "@/lib/database-values";

/** Quiet dots for option colours: ink on paper, no large colour blocks. */
const DOT: Record<SelectOption["color"], string> = {
  default: "#b8b6c8",
  gray: "#8e8ca6",
  brown: "#a07c62",
  orange: "#d08a4a",
  yellow: "#c9a93a",
  green: "#5f9a6e",
  blue: "#5b84b8",
  purple: "#8a6db5",
  pink: "#c26f97",
  red: "#c4555b",
};

export function OptionChip({ option }: { option: SelectOption }) {
  return (
    <span data-group={option.group} className="db-chip inline-flex max-w-full items-center gap-1.5 rounded-[4px] bg-selected px-1.5 py-px text-[13px] leading-5">
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: DOT[option.color] }} />
      <span className="truncate">{option.name}</span>
    </span>
  );
}

export interface CellProps {
  property: PublicProperty;
  value: PropertyValue | undefined;
  rowId: string;
  orgId: string;
  editable: boolean;
  people: ReadonlyMap<string, string>;
  members: ReadonlyArray<{ id: string; name: string }>;
  onChange: (value: PropertyValue) => void;
  /** Adds an option to the property; answers the option the server made. */
  onCreateOption: (option: Omit<SelectOption, "id">) => Promise<SelectOption | null>;
  /** KA-4: the whole row, when the cell is not in a view's rows (the peek). */
  row?: PublicRow | undefined;
  /** KU-7: the pull request the URL points at, when it is known. */
  github?: PublicGithubLink | undefined;
}

const cellBox = "flex h-[33px] w-full min-w-0 items-center px-2 text-left text-sm";

export function Cell(props: CellProps) {
  const { property, value, editable } = props;
  // KA-4
  if (property.type === "relation") {
    return <RelationCell property={property} rowId={props.rowId} orgId={props.orgId} editable={editable} row={props.row} />;
  }
  if (property.type === "rollup" || property.type === "formula") return <ComputedCell property={property} rowId={props.rowId} row={props.row} />;
  if (isComputed(property.type) || !editable) {
    return <ShownValue {...props} />;
  }
  if (property.type === "checkbox") return <CheckboxCell {...props} />;
  if (isTyped(property.type)) return <TypedCell {...props} />;
  if (property.type === "select" || property.type === "status" || property.type === "multi_select") {
    return <OptionsCell {...props} />;
  }
  if (property.type === "date") return <DateCell {...props} />;
  if (property.type === "person") return <PersonCell {...props} />;
  if (property.type === "files") return <FilesCell {...props} />;
  return <ShownValue {...props} value={value} />;
}

function ShownValue({ property, value, people, github }: CellProps) {
  if (property.type === "checkbox") {
    return (
      <div className={cellBox}>
        <CheckBox checked={value === true} />
      </div>
    );
  }
  if ((property.type === "select" || property.type === "status") && typeof value === "string") {
    const option = property.config.options?.find((o) => o.id === value);
    return <div className={cellBox}>{option ? <OptionChip option={option} /> : null}</div>;
  }
  if (property.type === "multi_select" && Array.isArray(value)) {
    return <div className={cn(cellBox, "gap-1 overflow-hidden")}>{chips(property, value)}</div>;
  }
  return (
    <div className={cn(cellBox, isComputed(property.type) && "text-muted-foreground")}>
      {github ? <GithubChip link={github} /> : <span className="truncate">{formatValue(property, value, people)}</span>}
    </div>
  );
}

function chips(property: PublicProperty, ids: readonly string[]) {
  return ids
    .map((id) => property.config.options?.find((o) => o.id === id))
    .filter((o): o is SelectOption => o !== undefined)
    .map((o) => <OptionChip key={o.id} option={o} />);
}

function CheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex h-4 w-4 items-center justify-center rounded-[4px] border",
        checked ? "border-foreground bg-foreground text-background" : "border-input",
      )}
    >
      {checked ? <Check className="h-3 w-3" strokeWidth={3} /> : null}
    </span>
  );
}

function CheckboxCell({ property, value, onChange }: CellProps) {
  const checked = value === true;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={property.name}
      className={cn(cellBox, "hover:bg-hover")}
      onClick={() => onChange(checked ? null : true)}
    >
      <CheckBox checked={checked} />
    </button>
  );
}

function TypedCell(props: CellProps) {
  const { property, value, onChange } = props;
  const { toast } = useToast();
  const [editing, setEditing] = React.useState(false);
  const [text, setText] = React.useState("");
  const start = () => {
    setText(editText(property, value));
    setEditing(true);
  };
  const commit = () => {
    setEditing(false);
    if (text === editText(property, value)) return;
    const parsed = parseInput(property, text);
    if (!parsed.ok) {
      toast(parsed.message);
      return;
    }
    onChange(parsed.value);
  };
  if (editing) {
    return (
      <input
        autoFocus
        aria-label={property.name}
        inputMode={property.type === "number" ? "decimal" : property.type === "phone" ? "tel" : undefined}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setEditing(false);
        }}
        className={cn(cellBox, "bg-background outline outline-2 outline-ring/40", property.type === "number" && "text-right")}
      />
    );
  }
  const shown = formatValue(property, value, props.people);
  return (
    <button
      type="button"
      onClick={start}
      aria-label={`${property.name}: ${props.github ? githubWords(props.github) : shown || "empty"}`}
      className={cn(cellBox, "hover:bg-hover", property.type === "number" && "justify-end")}
    >
      {property.type === "url" && typeof value === "string" ? (
        <a
          href={value}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(e) => e.stopPropagation()}
          className={props.github ? "min-w-0 hover:underline" : "truncate underline decoration-border underline-offset-2"}
        >
          {props.github ? <GithubChip link={props.github} className="align-middle" /> : shown}
        </a>
      ) : (
        <span className="truncate">{shown}</span>
      )}
    </button>
  );
}

/** A cell that opens a popover anchored to it. */
function PopoverCell({
  label,
  shown,
  children,
  open,
  onOpenChange,
  width = 240,
}: {
  label: string;
  shown: React.ReactNode;
  children: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  width?: number;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>
        <button
          type="button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => onOpenChange(true)}
          className={cn(cellBox, "gap-1 overflow-hidden hover:bg-hover", open && "bg-hover")}
        >
          {shown}
        </button>
      </PopoverAnchor>
      <PopoverContent align="start" style={{ width }} className="p-1" onOpenAutoFocus={(e) => e.preventDefault()}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

function OptionsCell(props: CellProps) {
  const { property, value, onChange, onCreateOption } = props;
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const multi = property.type === "multi_select";
  const options = property.config.options ?? [];
  const selected = multi ? (Array.isArray(value) ? value : []) : typeof value === "string" ? [value] : [];
  const q = query.trim().toLowerCase();
  const shownOptions = q ? options.filter((o) => o.name.toLowerCase().includes(q)) : options;
  const canCreate = q !== "" && !options.some((o) => o.name.toLowerCase() === q);

  const pick = (id: string) => {
    if (multi) onChange(toggleOption(value, id));
    else {
      onChange(selected[0] === id ? null : id);
      setOpen(false);
    }
    setQuery("");
  };
  const create = async () => {
    const draft = newOption(property, query);
    if (!draft) return;
    const made = await onCreateOption(draft);
    if (made) pick(made.id);
  };

  return (
    <PopoverCell
      label={`${property.name}: ${formatValue(property, value) || "empty"}`}
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setQuery("");
      }}
      shown={chips(property, selected)}
    >
      <input
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (shownOptions[0] && !canCreate) pick(shownOptions[0].id);
          else void create();
        }}
        placeholder={options.length ? "Search or create" : "Create an option"}
        aria-label="Search or create an option"
        className="mb-1 h-8 w-full rounded-sm bg-hover px-2 text-sm outline-none placeholder:text-faint"
      />
      <ul role="listbox" aria-multiselectable={multi} className="max-h-64 overflow-y-auto">
        {shownOptions.map((o) => (
          <li key={o.id} role="option" aria-selected={selected.includes(o.id)}>
            <button
              type="button"
              onClick={() => pick(o.id)}
              className="flex h-8 w-full items-center justify-between gap-2 rounded-sm px-2 text-left hover:bg-hover"
            >
              <OptionChip option={o} />
              {selected.includes(o.id) ? <Check className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : null}
            </button>
          </li>
        ))}
        {canCreate ? (
          <li>
            <button
              type="button"
              onClick={() => void create()}
              className="flex h-8 w-full items-center gap-2 truncate rounded-sm px-2 text-left text-sm hover:bg-hover"
            >
              <span className="text-muted-foreground">Create</span>
              <span className="truncate">{query.trim()}</span>
            </button>
          </li>
        ) : null}
      </ul>
    </PopoverCell>
  );
}

function DateCell(props: CellProps) {
  const { property, value, onChange } = props;
  const [open, setOpen] = React.useState(false);
  const date = value && typeof value === "object" && !Array.isArray(value) ? value : null;
  const start = date?.start.slice(0, 10) ?? "";
  const end = date?.end?.slice(0, 10) ?? "";
  const [withEnd, setWithEnd] = React.useState(Boolean(end));
  const write = (s: string, e: string) => {
    if (!s) return onChange(null);
    onChange(e && e >= s ? { start: s, end: e } : { start: s });
  };
  return (
    <PopoverCell
      label={`${property.name}: ${formatValue(property, value) || "empty"}`}
      open={open}
      onOpenChange={setOpen}
      shown={<span className="truncate">{formatValue(property, value)}</span>}
      width={260}
    >
      <div className="flex flex-col gap-2 p-2">
        <label className="flex items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">{withEnd ? "Start" : "Date"}</span>
          <input
            type="date"
            value={start}
            onChange={(e) => write(e.target.value, withEnd ? end : "")}
            className="h-8 rounded-sm bg-hover px-2 text-sm outline-none"
          />
        </label>
        {withEnd ? (
          <label className="flex items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">End</span>
            <input
              type="date"
              value={end}
              min={start || undefined}
              onChange={(e) => write(start, e.target.value)}
              className="h-8 rounded-sm bg-hover px-2 text-sm outline-none"
            />
          </label>
        ) : null}
        <div className="flex items-center justify-between text-sm">
          <button
            type="button"
            onClick={() => {
              setWithEnd((w) => !w);
              if (withEnd) write(start, "");
            }}
            className="text-muted-foreground hover:text-foreground"
          >
            {withEnd ? "No end date" : "End date"}
          </button>
          {date ? (
            <button
              type="button"
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
              className="text-muted-foreground hover:text-foreground"
            >
              Clear
            </button>
          ) : null}
        </div>
      </div>
    </PopoverCell>
  );
}

function PersonCell(props: CellProps) {
  const { property, value, onChange, members, people } = props;
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const ids = Array.isArray(value) ? value : [];
  const q = query.trim().toLowerCase();
  const list = q ? members.filter((m) => m.name.toLowerCase().includes(q)) : members;
  return (
    <PopoverCell
      label={`${property.name}: ${formatValue(property, value, people) || "empty"}`}
      open={open}
      onOpenChange={setOpen}
      shown={<span className="truncate">{formatValue(property, value, people)}</span>}
    >
      <input
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search people"
        aria-label="Search people"
        className="mb-1 h-8 w-full rounded-sm bg-hover px-2 text-sm outline-none placeholder:text-faint"
      />
      <ul role="listbox" aria-multiselectable className="max-h-64 overflow-y-auto">
        {list.map((m) => (
          <li key={m.id} role="option" aria-selected={ids.includes(m.id)}>
            <button
              type="button"
              onClick={() => {
                const next = toggleOption(ids, m.id);
                onChange(next.length ? next : null);
              }}
              className="flex h-8 w-full items-center justify-between gap-2 rounded-sm px-2 text-left text-sm hover:bg-hover"
            >
              <span className="truncate">{m.name}</span>
              {ids.includes(m.id) ? <Check className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : null}
            </button>
          </li>
        ))}
        {list.length === 0 ? <li className="px-2 py-1.5 text-sm text-faint">No one</li> : null}
      </ul>
    </PopoverCell>
  );
}

function FilesCell(props: CellProps) {
  const { property, value, onChange, orgId, rowId } = props;
  const { client } = useSession();
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  const ids = Array.isArray(value) ? value : [];
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    const added: string[] = [];
    for (const file of Array.from(files)) {
      const check = validateUploadSize(file);
      if (!check.ok) {
        toast(check.message);
        continue;
      }
      try {
        const res = await client.pages.uploadFile(orgId, rowId, file);
        added.push(res.file.id);
      } catch {
        toast(`Couldn't upload ${file.name}`);
      }
    }
    setBusy(false);
    if (added.length) onChange([...ids, ...added]);
  };
  return (
    <PopoverCell
      label={`${property.name}: ${formatValue(property, value) || "empty"}`}
      open={open}
      onOpenChange={setOpen}
      shown={<span className="truncate">{formatValue(property, value)}</span>}
    >
      <ul className="max-h-48 overflow-y-auto">
        {ids.map((id, i) => (
          <li key={id} className="flex h-8 items-center justify-between gap-2 px-2 text-sm">
            <span className="flex min-w-0 items-center gap-2 truncate">
              <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              File {i + 1}
            </span>
            <button
              type="button"
              aria-label={`Remove file ${i + 1}`}
              onClick={() => {
                const next = ids.filter((x) => x !== id);
                onChange(next.length ? next : null);
              }}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <input ref={input} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} />
      <button
        type="button"
        disabled={busy}
        onClick={() => input.current?.click()}
        className="flex h-8 w-full items-center rounded-sm px-2 text-left text-sm text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-60"
      >
        {busy ? "Uploading…" : "Upload a file"}
      </button>
    </PopoverCell>
  );
}
