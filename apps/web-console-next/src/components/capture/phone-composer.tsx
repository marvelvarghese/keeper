"use client";

import * as React from "react";
import { ArrowUp, Check, ChevronDown, FileText, Loader2, Plus, X } from "lucide-react";
import { LineWords } from "@/components/phone/page-line";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { writeCaptureAuto } from "@/lib/local-state";
import { pageTitle } from "@/lib/page-tree";
import type { useComposer } from "./use-composer";

/**
 * The box at a phone's foot, grown into a place to write or ask (keeper-phones
 * KZ-21): a card over the keyboard. Where a note goes is on its chip before it
 * is saved; the chip opens the other places.
 */
export function PhoneComposer({ composer, field, onKeyDown }: { composer: ReturnType<typeof useComposer>; field: React.RefObject<HTMLTextAreaElement | null>; onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void }) {
  const { text, setText, ask, setAsk, canAsk, dest, suggestion, other, busy, error, canSave, save, canSend, send } = composer;
  const [choosing, setChoosing] = React.useState(false);
  const into = dest === "suggest" ? suggestion?.page : dest === "other" ? other : null;
  const suggested = dest === "suggest" && Boolean(suggestion);
  const ready = ask ? canSend : canSave;
  return (
    <>
      <div className="compose-top">
        <DialogTitle className="sr-only">New note</DialogTitle>
        {canAsk ? (
          <div role="radiogroup" aria-label="Write or ask" className="phone-seg">
            {[false, true].map((on) => (
              <button
                key={String(on)}
                type="button"
                role="radio"
                aria-checked={ask === on}
                onClick={() => {
                  setAsk(on);
                  field.current?.focus();
                }}
              >
                {on ? "Ask" : "Write"}
              </button>
            ))}
          </div>
        ) : (
          <span />
        )}
        <DialogClose className="compose-x" disabled={busy}>
          <X aria-hidden />
          <span className="sr-only">Close</span>
        </DialogClose>
      </div>
      <textarea
        ref={field}
        aria-label={ask ? "Your question" : "Your note"}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={ask ? "Ask anything" : "A thought, a link, something to do"}
      />
      {error ? (
        <p role="alert" className="compose-error">
          {error}
        </p>
      ) : null}
      <div className="compose-foot">
        {ask ? (
          <span />
        ) : (
          <button type="button" className="compose-to" data-suggested={suggested ? "" : undefined} aria-label={`Save to: ${into ? pageTitle(into) : "A new page"}`} onClick={() => setChoosing(true)}>
            {into ? <FileText aria-hidden /> : <Plus aria-hidden />}
            <span>{into ? pageTitle(into) : "A new page"}</span>
            {suggested ? <small>Suggested</small> : <ChevronDown aria-hidden />}
          </button>
        )}
        <button type="button" className="compose-send" aria-label={ask ? "Ask" : "Save"} aria-busy={busy || undefined} disabled={!ready || busy} onClick={() => (ask ? send() : void save())}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : ask ? <ArrowUp aria-hidden /> : <Check aria-hidden />}
        </button>
      </div>
      <Dialog open={choosing} onOpenChange={setChoosing}>
        <DialogContent
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            // Back to the words, and the keyboard with them.
            e.preventDefault();
            field.current?.focus();
          }}
        >
          <SaveTo composer={composer} done={() => setChoosing(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

function SaveTo({ composer, done }: { composer: ReturnType<typeof useComposer>; done: () => void }) {
  const { dest, setChoice, suggestion, otherId, setOtherId, filter, setFilter, shown, pages, library, auto, setAuto, parts } = composer;
  const row = (key: string, icon: React.ReactNode, title: string, sub: string | null, on: boolean, pick: () => void) => (
    <li key={key}>
      <button
        type="button"
        aria-pressed={on}
        className="line-in"
        onClick={() => {
          pick();
          done();
        }}
      >
        <span className="line-tile" aria-hidden>
          {icon}
        </span>
        <LineWords title={title} sub={sub} />
        {on ? <Check className="h-5 w-5" aria-hidden /> : null}
      </button>
    </li>
  );
  return (
    <>
      <DialogTitle>Save to</DialogTitle>
      <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a page" aria-label="Find a page" type="search" />
      <ul className="lines">
        {filter.trim() ? null : (
          <>
            {suggestion ? row("suggest", <FileText className="h-5 w-5" />, pageTitle(suggestion.page), `Suggested: it has “${suggestion.matched.join("”, “")}”`, dest === "suggest", () => setChoice("suggest")) : null}
            {row("new", <Plus className="h-5 w-5" />, "A new page", parts.title ? `Called “${parts.title}”` : "Titled from your first line", dest === "new", () => setChoice("new"))}
          </>
        )}
        {shown.map((p) =>
          row(p.id, p.icon ?? <FileText className="h-5 w-5" />, pageTitle(p), p.root.id !== p.id ? pageTitle(p.root) : null, dest === "other" && p.id === otherId, () => {
            setOtherId(p.id);
            setChoice("other");
          }),
        )}
      </ul>
      {library.isLoading ? <p className="text-muted-foreground">Loading your pages…</p> : null}
      {!library.isLoading && shown.length === 0 ? <p className="text-muted-foreground">{pages.length === 0 ? "No pages yet." : "No page has that in its title."}</p> : null}
      <label className="flex items-center justify-between gap-3 border-t pt-4">
        <span>
          <span className="block font-semibold">Pick the page for me</span>
          <span className="block text-[14px] text-muted-foreground">You see where a note goes before it is saved.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={auto}
          onChange={(e) => {
            setAuto(e.target.checked);
            writeCaptureAuto(e.target.checked);
            setChoice(null);
          }}
          className="ink-switch"
        />
      </label>
    </>
  );
}
