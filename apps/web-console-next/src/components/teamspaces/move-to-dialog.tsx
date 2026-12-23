"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, CornerDownRight, FileText } from "lucide-react";
import type { PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { useIsOnline } from "@/components/meetings/use-all-meetings";
import { useFiling } from "@/components/meetings/use-filing";
import { cachedTreePages, isCachedDescendant, useRecents } from "@/components/pages/use-pages";
import { CommandInput, CommandItem, CommandList, CommandRoot } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { pageTitle } from "@/lib/page-tree";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { canMovePages, moveTargets, pagesToMoveUnder, type MoveTarget } from "@/lib/teamspaces";
import { TeamspaceIcon } from "./teamspace-icon";
import { useTeamspaces } from "./use-teamspaces";

/** Whether the menu has "Move to": for every page (KG-33), under another if nowhere else, but a row, and not for who may only read. */
export function useCanMove(page: PublicPage, enabled = true): boolean {
  const { workspace } = useFrame();
  const teamspaces = useTeamspaces(workspace.id, enabled);
  return enabled && page.kind !== "row" && canMovePages(workspace.role, teamspaces.data);
}

const ROW = "flex h-9 w-full items-center gap-2.5 rounded-sm px-2 text-left text-sm hover:bg-hover touch:h-11 touch:text-[15px]";

/** Where a page can go: under another page, to the top of a section, and a meeting back to Meetings. A dialog, not a submenu: the same on a phone. */
export function MoveToDialog({ page, open, onOpenChange }: { page: PublicPage; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[400px] grid-cols-[minmax(0,1fr)]">{open ? <MoveTo page={page} close={() => onOpenChange(false)} /> : null}</DialogContent>
    </Dialog>
  );
}

function MoveTo({ page, close }: { page: PublicPage; close: () => void }) {
  const { workspace } = useFrame();
  const filing = useFiling();
  const teamspaces = useTeamspaces(workspace.id);
  const meeting = filing.isMeeting(page);
  const targets = React.useMemo(() => moveTargets(page, teamspaces.data, { meeting }), [page, teamspaces.data, meeting]);
  const [under, setUnder] = React.useState(false);

  const top = (t: MoveTarget) => {
    close();
    void filing.place(page, { id: page.id, parentId: null, teamspaceId: t.teamspaceId }, t.label);
  };
  return (
    <>
      <div className="space-y-1 pr-8">
        <DialogTitle className="truncate">{under ? `Move “${pageTitle(page)}” under` : `Move “${pageTitle(page)}” to`}</DialogTitle>
        <DialogDescription>The pages inside it go too. Who can read them follows the new place.</DialogDescription>
      </div>
      {under ? (
        <UnderAPage page={page} onBack={() => setUnder(false)} close={close} />
      ) : (
        <ul className="-mx-2">
          <li>
            <button type="button" onClick={() => setUnder(true)} className={ROW}>
              <CornerDownRight className="h-4 w-[18px] shrink-0 text-faint" aria-hidden />
              <span className="truncate">Under a page…</span>
            </button>
          </li>
          {targets.map((t) => (
            <li key={t.teamspaceId ?? "workspace"}>
              <button type="button" onClick={() => top(t)} className={ROW}>
                {t.teamspaceId ? (
                  <TeamspaceIcon icon={t.icon} />
                ) : meeting ? (
                  <CalendarDays className="h-4 w-[18px] shrink-0 text-faint" aria-hidden />
                ) : (
                  <FileText className="h-4 w-[18px] shrink-0 text-faint" aria-hidden />
                )}
                <span className="truncate">{t.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** A search over the pages the member can change; before anything is typed, the ones visited lately. */
function UnderAPage({ page, onBack, close }: { page: PublicPage; onBack: () => void; close: () => void }) {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const { client } = useSession();
  const qc = useQueryClient();
  const filing = useFiling();
  const online = useIsOnline();
  const recents = useRecents(orgId);
  const teamspaces = useTeamspaces(orgId);
  const [text, setText] = React.useState("");
  const typed = text.trim();
  const [asked, setAsked] = React.useState("");
  React.useEffect(() => {
    const t = window.setTimeout(() => setAsked(typed), typed ? 200 : 0);
    return () => window.clearTimeout(t);
  }, [typed]);
  const found = useQuery({
    queryKey: [...qk.pages(orgId), "editable", asked],
    queryFn: () => client.pages.searchEditable(orgId, asked),
    enabled: asked.length > 0,
    staleTime: 10_000,
    retry: false,
  });
  const waiting = typed !== "" && online && (asked !== typed || found.isPending);
  const failed = typed !== "" && (!online || (asked === typed && found.isError));

  const choices = React.useMemo(() => {
    const from: PublicPage[] =
      typed === ""
        ? (recents.data ?? []).map((r) => r.page)
        : failed
          ? [...cachedTreePages(qc, orgId), ...(recents.data ?? []).map((r) => r.page)].filter((p) => pageTitle(p).toLowerCase().includes(typed.toLowerCase()))
          : (found.data?.results ?? []).map((r) => r.page);
    return pagesToMoveUnder(page, from, teamspaces.data, (id) => isCachedDescendant(qc, orgId, page.id, id));
  }, [typed, failed, found.data, recents.data, teamspaces.data, page, qc, orgId]);

  return (
    <CommandRoot shouldFilter={false} label="Pages" className="-mx-2 w-auto overflow-visible">
      <div className="flex items-center gap-1 px-2">
        <button
          type="button"
          aria-label="Back"
          onClick={onBack}
          className="-ml-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground touch:h-11 touch:w-11"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden />
        </button>
        <CommandInput
          autoFocus
          value={text}
          onValueChange={setText}
          placeholder="Find a page"
          aria-label="Find a page"
          className="h-11 rounded-[10px] border-[1.5px] border-input bg-background px-3 text-[15px]"
        />
      </div>
      <p role="status" className="px-2 pt-3 text-[13px] text-muted-foreground">
        {waiting
          ? "Searching…"
          : failed
            ? `${online ? "Couldn't search." : "You're offline."} ${choices.length > 0 ? "These pages on this device match." : "No page on this device matches."}`
            : choices.length > 0
              ? typed
                ? "Pages you can change"
                : "Recent pages"
              : typed
                ? "No page you can change has these words."
                : "Type to find a page."}
      </p>
      <CommandList className="max-h-[min(320px,45dvh)] px-0">
        {choices.map((p) => (
          <CommandItem
            key={p.id}
            value={p.id}
            className="min-h-9 gap-2.5 rounded-sm px-2 py-1.5 text-sm font-normal touch:min-h-11 touch:text-[15px]"
            onSelect={() => {
              close();
              void filing.place(page, { id: page.id, parentId: p.id }, `“${pageTitle(p)}”`, { under: p });
            }}
          >
            {p.icon ? (
              <span className="w-[18px] shrink-0 text-center leading-none" aria-hidden>
                {p.icon}
              </span>
            ) : (
              <FileText className="!size-4 text-faint" aria-hidden />
            )}
            <span className="truncate">{pageTitle(p)}</span>
          </CommandItem>
        ))}
      </CommandList>
    </CommandRoot>
  );
}
