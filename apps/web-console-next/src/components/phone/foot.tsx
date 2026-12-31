"use client";

import * as React from "react";
import { AudioLines, Plus, SquarePen } from "lucide-react";
import { usePathname } from "next/navigation";
import { useFrame } from "@/components/app/frame-context";
import { useCreateMeeting } from "@/components/meetings/use-meetings";
import { useMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { useWaitingForNotesCount } from "@/components/meetings/use-meetings-week";
import { usePageActions } from "@/components/pages/use-pages";
import { cn } from "@/lib/cn";
import { footOf, placeOf, type PlaceId } from "@/lib/phone/places";
import { PlaceNav } from "./place-nav";

/**
 * The foot of a phone's screen (keeper-phones KZ-2), where the tab bar was:
 * the one button for Home, Meetings and Ask, a box to write or ask in, and the
 * screen's own button. On a page it is `away` while the member reads down. It
 * is hidden while they write and on a meeting's page, which has its own bar
 * (styles/globals.css). None from 768px up.
 */
export function Foot({ away, onPlace }: { away: boolean; onPlace: (place: PlaceId) => void }) {
  const { workspace, openCapture, openChat } = useFrame();
  const pathname = usePathname() ?? "";
  const kind = footOf(pathname, workspace.slug);
  const createMeeting = useCreateMeeting(workspace.id, workspace.slug);
  const pages = usePageActions(workspace.id, workspace.slug);
  const waiting = useWaitingForNotesCount(workspace.id) > 0;
  const canAsk = useMeetingPrefs(workspace.id).data?.workspace?.aiChat !== false;
  if (!kind) return null;

  return (
    <div className="app-foot md:hidden" data-away={away && kind === "page" ? "" : undefined}>
      <div className="app-foot-row">
        <PlaceNav current={placeOf(pathname, workspace.slug, false)} waiting={waiting} onPlace={onPlace} />
        <span className="w-[54px] shrink-0" aria-hidden />
        {kind === "home" ? (
          <>
            <Box label="Write anything" onClick={openCapture} />
            <Round label="New meeting" onClick={() => void createMeeting()}>
              <AudioLines className="h-[22px] w-[22px]" aria-hidden />
            </Round>
          </>
        ) : null}
        {kind === "meetings" ? (
          <Wide label="Record now" onClick={() => void createMeeting()}>
            <span className="h-2.5 w-2.5 rounded-full bg-[#ff6369] dark:bg-[#cd2b31]" aria-hidden />
          </Wide>
        ) : null}
        {kind === "pages" ? (
          <Wide label="New page" onClick={() => void pages.create(null)}>
            <Plus className="h-[21px] w-[21px]" strokeWidth={2.2} aria-hidden />
          </Wide>
        ) : null}
        {kind === "page" ? (
          <>
            {canAsk ? <Box label="Ask about this page" onClick={() => openChat()} /> : <span className="flex-1" />}
            <Round label="New note" quiet onClick={openCapture}>
              <SquarePen className="h-[21px] w-[21px]" aria-hidden />
            </Round>
          </>
        ) : null}
      </div>
    </div>
  );
}

const PRESS = "transition-transform active:scale-[0.96]";

/** A field to look at, a button to press: what is typed is typed where it can be seen whole. */
function Box({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn("phone-float flex h-[54px] min-w-0 flex-1 items-center rounded-full bg-background px-5 text-[17px] text-muted-foreground", PRESS)}>
      <span className="truncate">{label}</span>
    </button>
  );
}

function Round({ label, quiet, onClick, children }: { label: string; quiet?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn("phone-float inline-flex h-[54px] w-[54px] shrink-0 items-center justify-center rounded-full", quiet ? "bg-background text-foreground" : "bg-primary text-primary-foreground", PRESS)}
    >
      {children}
    </button>
  );
}

function Wide({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={cn("phone-float ml-auto inline-flex h-[54px] shrink-0 items-center gap-2 rounded-full bg-primary pl-[18px] pr-[22px] text-[17px] font-semibold text-primary-foreground", PRESS)}>
      {children}
      {label}
    </button>
  );
}
