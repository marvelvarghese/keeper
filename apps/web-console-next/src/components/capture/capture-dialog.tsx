"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthUser } from "@saas/contracts/auth";
import { CHAT_TEXT_MAX_LENGTH } from "@saas/contracts/chat";
import type { PublicLibraryPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { markUnsent, unsentRegistry } from "@/components/app/use-device-sync";
import { useMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { useCreateMeeting } from "@/components/meetings/use-meetings";
import { usePageActions } from "@/components/pages/use-pages";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import {
  appendNoteToPage,
  noteDateLine,
  noteParts,
  removeNoteFromPage,
  suggestPage,
  type PageNoteDeps,
} from "@/lib/capture";
import { cn } from "@/lib/cn";
import { readCaptureAuto, writeCaptureAuto } from "@/lib/local-state";
import { pageTitle } from "@/lib/page-tree";
import { quickNoteLines } from "@/lib/quick-note";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { APP_SCHEMA_VERSION } from "@/lib/schema-version";
import { useSession } from "@/lib/session";

/** How many pages "Another page" lists at once. */
const SHOWN = 8;

type Choice = "suggest" | "new" | "other";

function online(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/** `“a”`, `“a” and “b”`, `“a”, “b” and “c”`. */
function quoted(words: readonly string[]): string {
  const q = words.map((w) => `“${w}”`);
  if (q.length <= 1) return q.join("");
  return `${q.slice(0, -1).join(", ")} and ${q[q.length - 1]}`;
}

/**
 * New note (keeper-core KP-10): a box to type anything into, and under it
 * where the note goes — the page Keeper suggests from the note's words (with
 * the words that matched), a new page titled from the first line, or a page
 * the member picks. The page is always shown before the note is saved.
 *
 * Opens from the sidebar's "New note", Home's write field and quick find.
 * Cmd/Ctrl+Enter saves. On a phone it is also where a question is written
 * (KZ-2): Write or Ask, over the same words.
 */
export function CaptureDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const { client } = useSession();
  const qc = useQueryClient();
  const { workspace, openChat } = useFrame();
  const orgId = workspace.id;
  const { toast } = useToast();
  const actions = usePageActions(orgId, workspace.slug);
  const createMeeting = useCreateMeeting(orgId, workspace.slug);

  const [text, setText] = React.useState("");
  // KZ-2: a phone's Write and Ask; a wide screen has the chat beside it.
  const canAsk = useMeetingPrefs(orgId).data?.workspace?.aiChat !== false;
  const [chosenAsk, setAsk] = React.useState(false);
  const ask = chosenAsk && canAsk;
  const [choice, setChoice] = React.useState<Choice | null>(null);
  const [otherId, setOtherId] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState("");
  const [auto, setAuto] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const field = React.useRef<HTMLTextAreaElement>(null);

  // A fresh composer each time it opens; the switch is the device's.
  React.useEffect(() => {
    if (!open) return;
    setText("");
    setAsk(false);
    setChoice(null);
    setOtherId(null);
    setFilter("");
    setError(null);
    setAuto(readCaptureAuto());
  }, [open]);

  // The pages a note can go to: the hundred edited most recently. Asked
  // afresh each time the composer opens, so a page made a moment ago (the
  // last note's new page, say) can be suggested for the next note; the last
  // answer shows meanwhile.
  const library = useQuery({
    queryKey: [...qk.pages(orgId), "library", "capture"],
    queryFn: () => client.pages.library(orgId, { sort: "edited", limit: 100 }),
    enabled: open,
    staleTime: 0,
  });
  const pages = React.useMemo<PublicLibraryPage[]>(
    () => (library.data?.pages ?? []).filter((p) => p.trashedAt === null),
    [library.data],
  );

  const parts = React.useMemo(() => noteParts(text), [text]);
  const suggestion = React.useMemo(() => suggestPage(text, pages), [text, pages]);
  const empty = text.trim() === "";

  // What is chosen: the member's pick, else the suggestion (when the switch
  // is on and there is one), else a new page.
  let dest: Choice = choice ?? (auto && suggestion ? "suggest" : "new");
  if (dest === "suggest" && !suggestion) dest = "new";
  const other = otherId ? (pages.find((p) => p.id === otherId) ?? null) : null;
  const target = dest === "suggest" ? (suggestion?.page ?? null) : dest === "other" ? other : null;

  const shown = React.useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = q ? pages.filter((p) => pageTitle(p).toLowerCase().includes(q)) : pages;
    return list.slice(0, SHOWN);
  }, [pages, filter]);

  const saveLabel = target ? `Add to ${pageTitle(target)}` : dest === "other" ? "Choose a page" : "Save as a new page";
  const canSave = !empty && !busy && (dest !== "other" || other !== null);

  /** What changing a page's document needs, for the person signed in. */
  const depsFor = (userId: string): PageNoteDeps => {
    const registry = unsentRegistry(userId, orgId);
    return {
      userId,
      orgId,
      load: async (pageId) => (await client.pages.getDoc(orgId, pageId)).state,
      save: (pageId, update, stateVector) =>
        client.pages.saveDoc(orgId, pageId, { update, stateVector, schemaVersion: APP_SCHEMA_VERSION }),
      markUnsent: (pageId) => markUnsent(registry, pageId, true),
      online,
    };
  };

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      if (!target) {
        const page = await actions.create(null, { open: false, title: parts.title, lines: parts.lines });
        if (!page) return; // the page actions said why
        onOpenChange(false);
        toast("Saved as a new page", {
          action: { label: "Open", onSelect: () => router.push(pagePath(workspace.slug, page.id)) },
          secondAction: { label: "Undo", onSelect: () => void actions.trash(page) },
        });
        return;
      }
      const userId = qc.getQueryData<AuthUser>(qk.profile())?.id ?? null;
      if (!userId) {
        setError("Couldn't save the note. Try again in a moment.");
        return;
      }
      const deps = depsFor(userId);
      const title = pageTitle(target);
      const pageId = target.id;
      const lines = quickNoteLines(text);
      const result = await appendNoteToPage(deps, pageId, lines, { heading: noteDateLine(new Date()) });
      if (result.status === "unavailable") {
        setError(`${title} isn't on this device yet. Save the note as a new page, or try again when you're online.`);
        return;
      }
      onOpenChange(false);
      const undo = async () => {
        const done = await removeNoteFromPage(deps, pageId, result.blockIds).catch(() => false);
        toast(done ? `Removed from ${title}` : "Couldn't undo that");
      };
      toast(result.status === "sent" ? `Added to ${title}` : `Kept on this device. It goes to ${title} when you're back online.`, {
        action: { label: "Open", onSelect: () => router.push(pagePath(workspace.slug, pageId)) },
        secondAction: { label: "Undo", onSelect: () => void undo() },
      });
    } catch {
      setError(target ? `Couldn't add to ${pageTitle(target)}. Your note is still here.` : "Couldn't save the note. It is still here.");
    } finally {
      setBusy(false);
    }
  };

  const question = text.trim();
  const canSend = question !== "" && question.length <= CHAT_TEXT_MAX_LENGTH;
  const send = () => {
    if (!canSend) return;
    onOpenChange(false);
    openChat({ question, scope: { kind: "all" } });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (ask) send();
      else void save();
    }
  };

  const option = (id: Choice, title: React.ReactNode, line: string) => (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3.5 rounded-[14px] px-3.5 py-3 hover:bg-hover",
        dest === id && "bg-selected hover:bg-selected",
      )}
    >
      <input
        type="radio"
        name="capture-destination"
        checked={dest === id}
        onChange={() => setChoice(id)}
        className="mt-px h-[22px] w-[22px] shrink-0 accent-primary"
      />
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[17px] font-semibold">{title}</span>
        <span className="block text-[14.5px] leading-[1.4] text-muted-foreground">{line}</span>
      </span>
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        // The note first: not the header's buttons, which come before it.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          field.current?.focus();
        }}
        className={cn(
          "ink top-16 block max-w-[720px] translate-y-0 gap-0 overflow-hidden rounded-[22px] p-0 data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in",
          // A phone: the whole screen, the note at the top, Save within reach.
          "max-md:top-0 max-md:flex max-md:h-dvh max-md:max-h-none max-md:w-screen max-md:max-w-none max-md:flex-col max-md:rounded-none max-md:pt-[env(safe-area-inset-top)]",
        )}
      >
        {/* KP-19: on a phone the canvas's header — Cancel, New note centred, Record. */}
        <div className="flex items-center gap-1 pl-[26px] pr-3.5 pt-2.5 max-md:gap-2 max-md:pl-2 max-md:pr-3 max-md:pt-2">
          <DialogClose asChild>
            <Button variant="quiet" size={null} className="hidden h-11 px-3 text-base font-semibold text-[#474560] dark:text-muted-foreground max-md:inline-flex" disabled={busy}>
              Cancel
            </Button>
          </DialogClose>
          <DialogTitle
            className={cn(
              "mr-auto text-[15px] font-semibold text-muted-foreground",
              canAsk ? "max-md:sr-only" : "max-md:mr-0 max-md:flex-1 max-md:text-center max-md:text-base max-md:font-bold max-md:text-foreground",
            )}
          >
            New note
          </DialogTitle>
          {canAsk ? (
            <div role="radiogroup" aria-label="Write or ask" className="mx-auto flex gap-0.5 rounded-full bg-selected p-1 md:hidden">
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
                  className={cn(
                    "h-9 rounded-full px-4 text-[15px] font-semibold",
                    ask === on ? "bg-background text-foreground shadow-[0_1px_2px_rgba(28,27,46,0.18)]" : "text-muted-foreground",
                  )}
                >
                  {on ? "Ask" : "Write"}
                </button>
              ))}
            </div>
          ) : null}
          <Button
            variant="quiet"
            size={null}
            aria-label="Record a meeting instead"
            className="h-11 px-2 font-semibold max-md:px-3 max-md:text-base max-md:text-[#474560] dark:max-md:text-muted-foreground"
            disabled={busy}
            onClick={() => {
              onOpenChange(false);
              void createMeeting();
            }}
          >
            <span className="h-[9px] w-[9px] rounded-full bg-destructive-strong" aria-hidden />
            <span className="max-md:hidden">Record a meeting instead</span>
            <span className="md:hidden">Record</span>
          </Button>
          <DialogClose asChild>
            <Button variant="quiet" className="h-11 px-2.5 font-semibold max-md:hidden" disabled={busy}>
              Close
            </Button>
          </DialogClose>
        </div>

        <textarea
          ref={field}
          aria-label={ask ? "Your question" : "Your note"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={ask ? "Ask anything you have written down." : "Write anything: a thought, a link, something to do."}
          className="block h-[190px] w-full resize-none bg-transparent px-[26px] pb-[18px] pt-1.5 text-[21px] leading-normal text-foreground outline-none placeholder:text-faint max-md:min-h-0 max-md:flex-1"
        />

        <fieldset hidden={ask} className="border-t px-3 pb-2.5 pt-4">
          <legend className="sr-only">Save to</legend>
          <p className="px-3.5 pb-1.5 text-[15px] font-bold" aria-hidden>
            Save to
          </p>
          {suggestion
            ? option(
                "suggest",
                <>
                  <span className="truncate">{pageTitle(suggestion.page)}</span>
                  <span className="ink-mark px-[7px] py-0.5 text-[13px] font-semibold">Suggested</span>
                </>,
                `Its title matches what you wrote: ${quoted(suggestion.matched)}. Added at the end, under today's date.`,
              )
            : null}
          {option(
            "new",
            "A new page",
            empty || !parts.title
              ? "Titled from your first line."
              : `Called “${parts.title}”, from your first line. You can rename it later.`,
          )}
          {option(
            "other",
            "Another page",
            other ? `Added at the end of ${pageTitle(other)}, under today's date.` : "Choose where it belongs yourself.",
          )}
          {dest === "other" ? (
            <div className="mb-1.5 ml-[50px] mr-3.5 mt-0.5 space-y-1">
              <label htmlFor="capture-find" className="sr-only">
                Find a page
              </label>
              <Input
                id="capture-find"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Find a page"
                className="h-11 rounded-xl border-[1.5px] px-3.5 text-[15px]"
              />
              <ul role="listbox" aria-label="Pages" className="max-h-[188px] overflow-y-auto">
                {shown.map((p) => (
                  <li key={p.id} role="option" aria-selected={p.id === otherId}>
                    <button
                      type="button"
                      onClick={() => setOtherId(p.id)}
                      className={cn(
                        "flex min-h-11 w-full items-center gap-2.5 rounded-[10px] px-3 text-left text-[15px] hover:bg-selected",
                        p.id === otherId && "bg-selected font-medium hover:bg-selected",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{pageTitle(p)}</span>
                      {p.root.id !== p.id ? (
                        <span className="shrink-0 text-[13px] text-muted-foreground">{pageTitle(p.root)}</span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
              {library.isLoading ? <p className="px-2 text-sm text-faint">Loading your pages…</p> : null}
              {!library.isLoading && shown.length === 0 ? (
                <p className="px-2 text-sm text-faint">{pages.length === 0 ? "No pages yet." : "No page has that in its title."}</p>
              ) : null}
            </div>
          ) : null}
        </fieldset>

        {error ? (
          <p role="alert" className="px-[26px] pb-2 text-sm text-[var(--ink-late)]">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t pb-3.5 pl-[26px] pr-3.5 pt-3 max-md:pb-[calc(env(safe-area-inset-bottom)+14px)]">
          <label className={cn("flex min-w-0 flex-1 basis-[260px] items-center gap-3 text-[15px]", ask && "hidden")}>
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
            <span className="min-w-0">
              <span className="block font-semibold">Pick the page for me</span>
              <span className="block text-[13px] text-muted-foreground">You see where a note goes before it is saved.</span>
            </span>
          </label>
          <Button
            size={null}
            className="ml-auto h-12 rounded-full px-[22px] text-[15px] font-bold max-md:h-[52px] max-md:w-full max-md:text-base"
            onClick={() => (ask ? send() : void save())}
            disabled={ask ? !canSend : !canSave}
            loading={busy}
          >
            {ask ? "Ask" : saveLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
