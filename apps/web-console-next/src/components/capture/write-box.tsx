"use client";

import * as React from "react";
import { ArrowUp, Check, ChevronDown, FileText, Mic, Sparkles } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { useCreateMeeting } from "@/components/meetings/use-meetings";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { pageTitle } from "@/lib/page-tree";
import { useComposer } from "./use-composer";

/**
 * The box on a wide screen (KL-3): write a note or ask, in one place. Under
 * the words it says where the note goes: the page suggested from them, or a
 * new one; any other page is picked in the New note dialog, which takes the
 * words over. Enter starts a new line in a note and sends a question.
 */
export function WriteBox({ autoFocus = false, onDone, className }: { autoFocus?: boolean; onDone?: () => void; className?: string }) {
  const { workspace, openComposer } = useFrame();
  const createMeeting = useCreateMeeting(workspace.id, workspace.slug);
  const field = React.useRef<HTMLTextAreaElement>(null);
  const done = React.useRef<() => void>(() => undefined);
  // The list of pages is asked for once there are words to match.
  const [used, setUsed] = React.useState(autoFocus);
  const c = useComposer({ open: used, onDone: () => done.current() });
  done.current = () => {
    c.reset();
    setUsed(false);
    onDone?.();
  };
  React.useEffect(() => {
    if (autoFocus) field.current?.focus();
  }, [autoFocus]);

  const go = () => {
    if (c.ask) c.send();
    else void c.save();
  };
  return (
    <div className={cn("write-box", className)}>
      <textarea
        ref={field}
        rows={2}
        value={c.text}
        aria-label={c.ask ? "Your question" : "Your note"}
        placeholder={c.ask ? "Ask anything you have written down" : "Write anything"}
        onFocus={() => setUsed(true)}
        onChange={(e) => c.setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          if (!(e.metaKey || e.ctrlKey || (c.ask && !e.shiftKey))) return;
          e.preventDefault();
          go();
        }}
        className="block max-h-60 min-h-[52px] w-full resize-none bg-transparent text-[17px] leading-normal outline-none [field-sizing:content] placeholder:text-faint"
      />
      {c.error ? (
        <p role="alert" className="pb-1 text-sm text-[var(--ink-late)]">
          {c.error}
        </p>
      ) : null}
      <div className="mt-1.5 flex items-center gap-2">
        {c.canAsk ? (
          <div role="radiogroup" aria-label="Write or ask" className="flex gap-0.5 rounded-[11px] bg-selected p-[3px]">
            {[false, true].map((on) => (
              <button
                key={String(on)}
                type="button"
                role="radio"
                aria-checked={c.ask === on}
                onClick={() => {
                  setUsed(true);
                  c.setAsk(on);
                  field.current?.focus();
                }}
                className={cn(
                  "h-7 rounded-lg px-3 text-sm font-semibold touch:h-10",
                  c.ask === on ? "bg-background text-foreground shadow-[0_1px_3px_rgba(28,27,46,0.18)] dark:bg-[#474656]" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {on ? "Ask" : "Write"}
              </button>
            ))}
          </div>
        ) : null}
        <span className="flex-1" />
        {/* KG-34: one press, and the meeting it makes is recording. Out of the way once there are words. */}
        {c.empty && !c.ask ? (
          <button
            type="button"
            onClick={() => void createMeeting({ record: true })}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-muted-foreground hover:bg-hover hover:text-foreground touch:h-11"
          >
            <Mic className="h-[18px] w-[18px]" aria-hidden />
            Record now
          </button>
        ) : null}
        {!c.ask && !c.empty ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={c.target ? `Goes to ${pageTitle(c.target)}` : "Goes to a new page"}
              className={cn(
                "inline-flex h-[34px] min-w-0 max-w-[260px] items-center gap-1.5 rounded-full px-3 text-sm font-semibold touch:h-11",
                c.target ? "bg-[var(--ink-mark)]" : "bg-selected",
              )}
            >
              {c.target ? <Sparkles className="h-4 w-4 shrink-0" aria-hidden /> : <FileText className="h-4 w-4 shrink-0" aria-hidden />}
              <span className="truncate">{c.target ? pageTitle(c.target) : "A new page"}</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {c.suggestion ? (
                <DropdownMenuItem onSelect={() => c.setChoice("suggest")}>
                  <span className="min-w-0 flex-1 truncate">{pageTitle(c.suggestion.page)}</span>
                  {c.dest === "suggest" ? <Check aria-label="Chosen" /> : null}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={() => c.setChoice("new")}>
                <span className="flex-1">A new page</span>
                {c.dest === "new" ? <Check aria-label="Chosen" /> : null}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  const text = c.text;
                  done.current();
                  openComposer({ text, choice: "other" });
                }}
              >
                Another page…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <button
          type="button"
          onClick={go}
          disabled={c.ask ? !c.canSend : !c.canSave}
          aria-label={c.ask ? "Ask" : c.saveLabel}
          title={c.ask ? "Ask" : c.saveLabel}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-30 touch:h-11 touch:w-11"
        >
          <ArrowUp className="h-[18px] w-[18px]" aria-hidden />
        </button>
      </div>
    </div>
  );
}

/**
 * The box on the other screens: a small button at the foot of the page, out of
 * the way while it is read down. Cmd+J is Ask itself, beside the page.
 */
export function FloatingBox({ away }: { away: boolean }) {
  const [open, setOpen] = React.useState(false);
  const box = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    setTimeout(() => button.current?.focus({ preventScroll: true }), 0);
  };
  if (!open) {
    return (
      <div className="app-write max-md:hidden" data-away={away ? "" : undefined}>
        <button ref={button} type="button" onClick={() => setOpen(true)} className="app-write-button">
          Write or ask
        </button>
      </div>
    );
  }
  return (
    <div
      ref={box}
      className="app-write max-md:hidden"
      data-open=""
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        close();
      }}
      onBlur={(e) => {
        // Left with nothing in it, it goes back to a button. A menu of its own is not leaving.
        const to = e.relatedTarget as Node | null;
        if (to && !box.current?.contains(to) && !(to instanceof Element && to.closest("[data-radix-popper-content-wrapper]")) && !box.current?.querySelector("textarea")?.value.trim()) setOpen(false);
      }}
    >
      <WriteBox autoFocus onDone={() => setOpen(false)} className="w-[min(600px,86%)]" />
    </div>
  );
}
