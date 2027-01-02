"use client";

import * as React from "react";
import { MessageCircle, Mic, Pencil, Plus } from "lucide-react";
import { usePathname } from "next/navigation";
import { useFrame } from "@/components/app/frame-context";
import { useMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { useCreateMeeting, useMeetingByPage } from "@/components/meetings/use-meetings";
import { useWaitingForNotesCount } from "@/components/meetings/use-meetings-week";
import { usePageActions } from "@/components/pages/use-pages";
import { cn } from "@/lib/cn";
import { footOf, placeOf, type PlaceId } from "@/lib/phone/places";
import { pageIdFromPath } from "@/lib/routes";
import { callPage } from "@/lib/phone/page-call";
import { PlaceNav } from "./place-nav";

/**
 * The foot of a phone's screen (keeper-phones KZ-2), where the tab bar was:
 * the one button for Home, Meetings and Ask, a box to write or ask in, and the
 * screen's own button. On a page it is `away` while the member reads down. It
 * is hidden while they write and on a meeting's page, which has its own bar
 * (styles/globals.css). None from 768px up. A screen opened from another has a
 * way back at its top, and no places here (KZ-20).
 */
export function Foot({ away, pushed, onPlace }: { away: boolean; pushed: boolean; onPlace: (place: PlaceId) => void }) {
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
        {pushed && kind !== "home" ? null : (
          <>
            <PlaceNav current={placeOf(pathname, workspace.slug, false)} waiting={waiting} onPlace={onPlace} />
            <span className="w-[54px] shrink-0" aria-hidden />
          </>
        )}
        {kind === "home" ? (
          <>
            <Box label="Write anything" onClick={openCapture} />
            <Round label="Record now" onClick={() => void createMeeting({ record: true })}>
              <Mic className="h-[22px] w-[22px]" aria-hidden />
            </Round>
          </>
        ) : null}
        {kind === "meetings" ? (
          <Wide label="Record now" onClick={() => void createMeeting({ record: true })}>
            <Mic className="h-[21px] w-[21px] text-[#ff8a8f] dark:text-[#cd2b31]" aria-hidden />
          </Wide>
        ) : null}
        {kind === "pages" ? (
          <Wide label="New page" onClick={() => void pages.create(null)}>
            <Plus className="h-[21px] w-[21px]" aria-hidden />
          </Wide>
        ) : null}
        {kind === "page" ? (
          <>
            {/* A database's own, in place of the two after it (styles/phone-screens.css). */}
            <span className="foot-row-new ml-auto">
              <Wide label="New row" onClick={() => callPage("row")}>
                <Plus className="h-[21px] w-[21px]" aria-hidden />
              </Wide>
            </span>
            {canAsk ? <AskHere icon={pushed ? <MessageCircle className="h-5 w-5 shrink-0" aria-hidden /> : null} onClick={() => openChat()} /> : <span className="flex-1" />}
            <Round label="Write on this page" quiet onClick={() => callPage("write")}>
              <Pencil className="h-[22px] w-[22px]" aria-hidden />
            </Round>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** KZ-21: what it asks about, by what the page is. */
function AskHere({ icon, onClick }: { icon: React.ReactNode; onClick: () => void }) {
  const { workspace } = useFrame();
  const meeting = useMeetingByPage(workspace.id, pageIdFromPath(usePathname() ?? "") ?? "").data;
  return <Box label={meeting ? "Ask about this meeting" : "Ask about this page"} icon={icon} onClick={onClick} />;
}

/** A field to look at, a button to press: what is typed is typed where it can be seen whole. */
function Box({ label, icon = null, onClick }: { label: string; icon?: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="foot-box">
      {icon}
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
      className={cn("foot-round", quiet && "foot-round-quiet")}
    >
      {children}
    </button>
  );
}

function Wide({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="foot-wide ml-auto">
      {children}
      {label}
    </button>
  );
}
