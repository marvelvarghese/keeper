"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AudioLines, FileText, MessageCircleQuestion, Search, SquarePen, X } from "lucide-react";
import { CHAT_TEXT_MAX_LENGTH } from "@saas/contracts/chat";
import { usePhone } from "@/components/phone/use-phone";
import { useCreateMeeting } from "@/components/meetings/use-meetings";
import { matchCommands } from "@/lib/commands";
import { filterByKind, SEARCH_KINDS, type SearchKind } from "@/lib/search-kinds";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useShortcutHint } from "@/lib/use-shortcut-hint";
import { cn } from "@/lib/cn";
import { CommandEmpty, CommandInput, CommandItem, CommandList, CommandRoot } from "@/components/ui/command";
import { useBeside } from "./beside";
import { useFrame } from "./frame-context";
import { SearchPreview } from "./search-preview";
import { SnippetText } from "./snippet-text";
import { useSearchResults } from "./search-source";

/** What the last row is called in the list: no page's id begins so. */
const ASK = "ask:";

/**
 * Quick find (cmd-K): a field and its results; where there is room, the page
 * of the one chosen beside them, at the words that were found (KL-4).
 */
export function SearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { workspace, openCapture, openChat } = useFrame();
  const beside = useBeside();
  const phone = usePhone();
  const besideKeys = useShortcutHint("Enter");
  const [chosen, setChosen] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [kind, setKind] = React.useState<SearchKind>("all");
  const found = useSearchResults(query, workspace.id, kind);
  const searching = found.searching;
  const results = React.useMemo(() => filterByKind(found.results, kind), [found.results, kind]);
  const commands = React.useMemo(() => (kind === "all" ? matchCommands(query) : []), [query, kind]);
  const createMeeting = useCreateMeeting(workspace.id, workspace.slug);

  // Not while the first results are on their way: Enter would ask, and not open.
  // A phone offers to ask when nothing was found (KZ-21).
  const question = (phone ? results.length > 0 || searching : searching && results.length === 0) ? "" : query.trim().slice(0, CHAT_TEXT_MAX_LENGTH);
  const shown = results.find((r) => r.id === chosen) ?? null;

  // The first row is the chosen one until somebody moves: results come in two
  // answers, and the better ones come last, above the others.
  const moved = React.useRef(false);
  const command = commands[0] ? `command:${commands[0].id}` : undefined;
  const first = (phone ? (results[0]?.id ?? command) : (command ?? results[0]?.id)) ?? (question ? ASK : "");
  React.useEffect(() => {
    moved.current = false;
  }, [query, kind, open]);
  React.useEffect(() => {
    if (!moved.current) setChosen(first);
  }, [first, query, kind, open]);

  // A fresh field each time it opens.
  React.useEffect(() => {
    if (!open) {
      setQuery("");
      setKind("all");
    }
  }, [open]);

  // First on a wide screen; on a phone after what was found, as the design has it.
  const doing = commands.map((c) => (
              <CommandItem
                key={c.id}
                data-command=""
                value={`command:${c.id}`}
                onSelect={() => {
                  onOpenChange(false);
                  if (c.id === "new-meeting") void createMeeting();
                  else if (c.id === "new-note") openCapture();
                }}
              >
                {c.id === "new-note" ? <SquarePen aria-hidden /> : <AudioLines aria-hidden />}
                <span className="truncate">{c.label}</span>
              </CommandItem>
            ));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        sheet={false}
        aria-describedby={undefined}
        className={cn(
          "top-24 block max-w-[700px] lg:top-16 lg:max-w-[1040px] translate-y-0 gap-0 overflow-hidden rounded-[22px] p-0 data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in",
          // A phone: the whole screen; the field is over an iPhone's keyboard,
          // and at the top of an Android phone (KZ-21, styles/phone-screens.css).
          "find",
        )}
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        {/* The results come from the source already matched; cmdk only moves
            the selection. */}
        <CommandRoot
          shouldFilter={false}
          label="Search"
          value={chosen}
          onValueChange={setChosen}
          onPointerMove={() => {
            moved.current = true;
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") moved.current = true;
            if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing || !shown) return;
            // KL-4: beside the page on screen; openPage itself knows where there is no room.
            e.preventDefault();
            onOpenChange(false);
            const at = shown.href.indexOf("#");
            beside.openPage(shown.id, at < 0 ? "" : shown.href.slice(at));
          }}
          className="max-md:min-h-0 max-md:flex-1"
        >
          <div className="find-bar flex items-center gap-3 border-b py-2 pl-[22px] pr-3.5">
            <Search className="h-[22px] w-[22px] shrink-0 text-muted-foreground" aria-hidden />
            <CommandInput
              value={query}
              onValueChange={setQuery}
              placeholder={`Search ${workspace.name}`}
            />
            <DialogClose className="find-x h-11 shrink-0 rounded-[10px] px-2.5 text-sm font-semibold text-muted-foreground hover:bg-hover hover:text-foreground">
              <X className="md:hidden" aria-hidden />
              <span className="max-md:sr-only">Close</span>
            </DialogClose>
          </div>
          {/* KG-30: narrow the results to pages or meetings. */}
          <div role="group" aria-label="Show" className="phone-chips find-kinds flex gap-1 px-[18px] pb-1.5 pt-2.5">
            {SEARCH_KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                aria-pressed={kind === k.id}
                onClick={() => setKind(k.id)}
                className={cn(
                  "h-[34px] rounded-[9px] px-3 text-sm font-semibold transition-colors",
                  kind === k.id ? "bg-primary text-primary-foreground" : "bg-selected text-[var(--ink-soft)] hover:text-foreground",
                )}
              >
                {k.label}
              </button>
            ))}
          </div>
          <div className="search-body find-body">
          <CommandList className="max-md:max-h-none max-md:flex-1 max-md:overscroll-contain max-md:pb-[calc(env(safe-area-inset-bottom)+8px)]">
            {searching || commands.length > 0 ? null : <CommandEmpty>No results</CommandEmpty>}
            {phone ? null : doing}
            {phone && !query.trim() && results.length > 0 ? <p className="phone-group">Recent</p> : null}
            {results.map((r) => (
              <CommandItem
                key={r.id}
                value={r.id}
                data-meeting={r.kind === "meeting" ? "" : undefined}
                onSelect={() => {
                  onOpenChange(false);
                  router.push(r.href);
                }}
              >
                {r.kind === "meeting" && !r.icon ? (
                  <AudioLines aria-hidden />
                ) : r.icon ? (
                  <span className="w-4 shrink-0 text-center leading-none" aria-hidden>
                    {r.icon}
                  </span>
                ) : (
                  <FileText aria-hidden />
                )}
                {r.snippet ? (
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{r.title}</span>
                    <SnippetText snippet={r.snippet} />
                  </span>
                ) : (
                  <span className="truncate">{r.title}</span>
                )}
              </CommandItem>
            ))}
            {phone && commands.length > 0 ? <p className="phone-group">Do something</p> : null}
            {phone ? doing : null}
            {question ? (
              <CommandItem
                value={ASK}
                onSelect={() => {
                  onOpenChange(false);
                  openChat({ question, scope: { kind: "all" } });
                }}
              >
                <MessageCircleQuestion aria-hidden />
                <span className="truncate">Ask “{question}”</span>
              </CommandItem>
            ) : null}
          </CommandList>
          {phone ? null : <SearchPreview result={shown} query={query} />}
          </div>
          {/* The canvas's key hints; a phone has no keyboard to hint at. */}
          <p className="flex flex-wrap gap-x-[18px] gap-y-1.5 border-t px-[22px] py-3 text-[13px] text-muted-foreground max-md:hidden">
            <span>
              <Kbd>Up</Kbd> <Kbd>Down</Kbd> to move
            </span>
            <span>
              <Kbd>Enter</Kbd> to open
            </span>
            {beside.canOpen() ? (
              <span>
                <Kbd>{besideKeys}</Kbd> to open beside
              </span>
            ) : null}
            <span>
              <Kbd>Esc</Kbd> to close
            </span>
          </p>
        </CommandRoot>
      </DialogContent>
    </Dialog>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded-[5px] bg-selected px-1.5 py-px font-sans text-xs font-semibold">{children}</kbd>;
}
