"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AudioLines, FileText, Search, SquarePen } from "lucide-react";
import { useCreateMeeting } from "@/components/meetings/use-meetings";
import { matchCommands } from "@/lib/commands";
import { filterByKind, SEARCH_KINDS, type SearchKind } from "@/lib/search-kinds";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { CommandEmpty, CommandInput, CommandItem, CommandList, CommandRoot } from "@/components/ui/command";
import { useFrame } from "./frame-context";
import { useSearchResults } from "./search-source";

/** Quick find (cmd-K): a field and its results. */
export function SearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { workspace, openCapture } = useFrame();
  const [query, setQuery] = React.useState("");
  const [kind, setKind] = React.useState<SearchKind>("all");
  const found = useSearchResults(query, workspace.id, kind);
  const searching = found.searching;
  const results = React.useMemo(() => filterByKind(found.results, kind), [found.results, kind]);
  const commands = React.useMemo(() => (kind === "all" ? matchCommands(query) : []), [query, kind]);
  const createMeeting = useCreateMeeting(workspace.id, workspace.slug);

  // A fresh field each time it opens.
  React.useEffect(() => {
    if (!open) {
      setQuery("");
      setKind("all");
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className={cn(
          "top-[12dvh] block max-w-[620px] translate-y-0 gap-0 overflow-hidden p-0 data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in",
          // A phone (KG-18): the whole screen, the field at the top under the
          // status bar, the results down to the home indicator.
          "max-md:top-0 max-md:flex max-md:h-dvh max-md:max-h-none max-md:w-screen max-md:max-w-none max-md:flex-col max-md:rounded-none max-md:pt-[env(safe-area-inset-top)]",
        )}
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        {/* The results come from the source already matched; cmdk only moves
            the selection. */}
        <CommandRoot shouldFilter={false} label="Search" className="max-md:min-h-0 max-md:flex-1">
          <div className="flex items-center gap-2 border-b px-3">
            <Search className="h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
            <CommandInput
              value={query}
              onValueChange={setQuery}
              placeholder={`Search ${workspace.name}`}
            />
            <DialogClose className="-mr-1 h-10 shrink-0 rounded-sm px-2 text-[15px] text-primary md:hidden">Cancel</DialogClose>
          </div>
          {/* KG-30: narrow the results to pages or meetings. */}
          <div role="group" aria-label="Show" className="flex gap-1 border-b px-3 py-1.5">
            {SEARCH_KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                aria-pressed={kind === k.id}
                onClick={() => setKind(k.id)}
                className={cn(
                  "h-6 rounded-sm px-2 text-xs",
                  kind === k.id ? "bg-selected font-medium text-foreground" : "text-muted-foreground hover:bg-hover hover:text-foreground",
                )}
              >
                {k.label}
              </button>
            ))}
          </div>
          <CommandList className="max-md:max-h-none max-md:flex-1 max-md:overscroll-contain max-md:pb-[calc(env(safe-area-inset-bottom)+8px)]">
            {searching || commands.length > 0 ? null : <CommandEmpty>No results</CommandEmpty>}
            {commands.map((c) => (
              <CommandItem
                key={c.id}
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
            ))}
            {results.map((r) => (
              <CommandItem
                key={r.id}
                value={r.id}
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
                <span className="truncate">{r.title}</span>
              </CommandItem>
            ))}
          </CommandList>
        </CommandRoot>
      </DialogContent>
    </Dialog>
  );
}
