"use client";

import * as React from "react";
import { FileText } from "lucide-react";
import { insertMention, mentionQueryAt } from "@/lib/comments";
import { useMembers } from "@/lib/use-members";
import { useSession } from "@/lib/session";

interface Option {
  id: string;
  label: string;
  kind: "person" | "page";
}

/**
 * A comment field where `@` offers members, then pages by title (KC-8). The
 * choice is written as `@[usr_…]` or `@[pg_…]`, which the thread shows as a
 * name or a page. Arrow keys move, Enter or Tab chooses, Escape closes.
 */
export function MentionTextarea({
  orgId,
  value,
  onChange,
  onSubmit,
  ...rest
}: {
  orgId: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
} & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange" | "onSubmit">) {
  const { client } = useSession();
  const members = useMembers(orgId);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const [at, setAt] = React.useState<{ start: number; query: string } | null>(null);
  const [pages, setPages] = React.useState<Option[]>([]);
  const [active, setActive] = React.useState(0);

  React.useEffect(() => {
    if (!at || at.query.length === 0) {
      setPages([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void client.pages
        .searchTitles(orgId, at.query, 5)
        .then((found) => alive && setPages(found.map((p) => ({ id: p.id, label: p.title || "Untitled", kind: "page" as const }))))
        .catch(() => alive && setPages([]));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [at, client, orgId]);

  const options: Option[] = React.useMemo(() => {
    if (!at) return [];
    const q = at.query.toLowerCase();
    const people = (members.data ?? [])
      .filter((m) => m.subjectId.startsWith("usr_"))
      .map((m) => ({ id: m.subjectId, label: m.displayName?.trim() || m.email || "Someone", kind: "person" as const, email: m.email ?? "" }))
      .filter((m) => !q || m.label.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))
      .slice(0, 5)
      .map(({ id, label, kind }) => ({ id, label, kind }));
    return [...people, ...pages];
  }, [at, members.data, pages]);

  const track = (text: string, caret: number) => {
    const found = mentionQueryAt(text, caret);
    setAt(found);
    setActive(0);
  };

  const choose = (option: Option) => {
    const el = ref.current;
    if (!at || !el) return;
    const next = insertMention(value, at.start, el.selectionStart ?? value.length, option.id);
    onChange(next.text);
    setAt(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  };

  return (
    <div className="relative flex-1">
      <textarea
        {...rest}
        ref={ref}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          track(e.target.value, e.target.selectionStart ?? e.target.value.length);
        }}
        onKeyDown={(e) => {
          if (at && options.length > 0) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              choose(options[active]!);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setAt(null);
              return;
            }
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSubmit();
          }
        }}
        aria-autocomplete="list"
        aria-expanded={at !== null && options.length > 0}
      />
      {at && options.length > 0 ? (
        <ul role="listbox" className="absolute left-0 top-full z-50 mt-1 w-full overflow-hidden rounded-[6px] border border-border bg-popover py-1 text-sm shadow-float">
          {options.map((option, i) => (
            <li key={`${option.kind}:${option.id}`} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(option);
                }}
                className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left ${i === active ? "bg-hover" : ""}`}
              >
                {option.kind === "page" ? <FileText className="h-3.5 w-3.5 text-faint" aria-hidden /> : <span className="text-faint">@</span>}
                <span className="truncate text-foreground">{option.label}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
