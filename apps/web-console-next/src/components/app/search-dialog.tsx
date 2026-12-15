"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AudioLines, FileText, Search } from "lucide-react";
import { useCreateMeeting } from "@/components/meetings/use-meetings";
import { matchCommands } from "@/lib/commands";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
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
  const { workspace } = useFrame();
  const [query, setQuery] = React.useState("");
  const { results, searching } = useSearchResults(query, workspace.id);
  const commands = React.useMemo(() => matchCommands(query), [query]);
  const createMeeting = useCreateMeeting(workspace.id, workspace.slug);

  // A fresh field each time it opens.
  React.useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="top-[12dvh] block max-w-[620px] translate-y-0 gap-0 overflow-hidden p-0 data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in"
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        {/* The results come from the source already matched; cmdk only moves
            the selection. */}
        <CommandRoot shouldFilter={false} label="Search">
          <div className="flex items-center gap-2 border-b px-3">
            <Search className="h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
            <CommandInput
              value={query}
              onValueChange={setQuery}
              placeholder={`Search ${workspace.name}`}
            />
          </div>
          <CommandList>
            {searching || commands.length > 0 ? null : <CommandEmpty>No results</CommandEmpty>}
            {commands.map((c) => (
              <CommandItem
                key={c.id}
                value={`command:${c.id}`}
                onSelect={() => {
                  onOpenChange(false);
                  if (c.id === "new-meeting") void createMeeting();
                }}
              >
                <AudioLines aria-hidden />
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
                {r.icon ? (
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
