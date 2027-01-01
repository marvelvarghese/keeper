"use client";

import * as React from "react";
import { FileText, Search } from "lucide-react";
import type { PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { useSearchResults } from "@/components/app/search-source";
import { CommandEmpty, CommandInput, CommandItem, CommandList, CommandRoot } from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

/** Which page the chosen ones go inside (KL-4). */
export function MovePagesDialog({ pages, open, onOpenChange, onMove }: { pages: readonly PublicPage[]; open: boolean; onOpenChange: (open: boolean) => void; onMove: (into: { id: string; title: string }) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideClose aria-describedby={undefined} className="top-24 block max-w-[560px] translate-y-0 overflow-hidden rounded-[22px] p-0">
        <DialogTitle className="px-[22px] pt-4 text-[15px] font-semibold text-muted-foreground">
          {pages.length === 1 ? "Move 1 page into" : `Move ${pages.length} pages into`}
        </DialogTitle>
        {open ? <Places pages={pages} onMove={onMove} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Places({ pages, onMove }: { pages: readonly PublicPage[]; onMove: (into: { id: string; title: string }) => void }) {
  const { workspace } = useFrame();
  const [query, setQuery] = React.useState("");
  const found = useSearchResults(query, workspace.id, "pages");
  const moving = new Set(pages.map((p) => p.id));
  // Into itself is no place; into a page inside it the server refuses, and says so.
  const places = found.results.filter((r) => !moving.has(r.id));
  return (
    <CommandRoot shouldFilter={false} label="Pages">
      <div className="flex items-center gap-3 border-b pb-1 pl-[22px] pr-3.5">
        <Search className="h-[22px] w-[22px] shrink-0 text-muted-foreground" aria-hidden />
        <CommandInput value={query} onValueChange={setQuery} placeholder="Find a page" />
      </div>
      <CommandList>
        {found.searching ? null : <CommandEmpty>No pages found</CommandEmpty>}
        {places.map((r) => (
          <CommandItem key={r.id} value={r.id} onSelect={() => onMove({ id: r.id, title: r.title })}>
            {r.icon ? (
              <span className="w-5 shrink-0 text-center leading-none" aria-hidden>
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
  );
}
