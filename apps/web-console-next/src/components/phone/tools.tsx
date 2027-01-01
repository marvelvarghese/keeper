"use client";

import * as React from "react";
import { Plus, Search } from "lucide-react";
import { usePathname } from "next/navigation";
import { useFrame } from "@/components/app/frame-context";
import { useCreateMeeting } from "@/components/meetings/use-meetings";
import { footOf } from "@/lib/phone/places";

/** The round buttons at the right of a phone's header on Home, Meetings and All pages (keeper-phones KZ-20). */
export function PhoneTools() {
  const { workspace, openSearch } = useFrame();
  const kind = footOf(usePathname() ?? "", workspace.slug);
  const createMeeting = useCreateMeeting(workspace.id, workspace.slug);
  if (!kind || kind === "page") return null;
  return (
    <>
      <button type="button" aria-label="Search" onClick={openSearch} className="head-button md:hidden">
        <Search className="h-[22px] w-[22px]" aria-hidden />
      </button>
      {kind === "meetings" ? (
        <button type="button" aria-label="New meeting" onClick={() => void createMeeting()} className="head-button md:hidden">
          <Plus className="h-[22px] w-[22px]" aria-hidden />
        </button>
      ) : null}
    </>
  );
}
