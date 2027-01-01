"use client";

import * as React from "react";
import { BackGlyph } from "./back-glyph";
import { MenuGlyph } from "./menu-glyph";

/**
 * A screen over the app on a phone (keeper-phones KZ-21), as Settings and the
 * inbox are: the same header as the app's own, with a way back, over a page
 * that scrolls under it.
 */
export function ScreenOver({ title, named = false, menu = false, tools, backRef, onBack, children }: { title: string; /** The title is the header's from the start, for a screen opened from a list. */ named?: boolean; /** What `onBack` goes to is the side menu, which the screen was chosen in. */ menu?: boolean; tools?: React.ReactNode; backRef?: React.Ref<HTMLButtonElement>; onBack: () => void; children: React.ReactNode }) {
  const [under, setUnder] = React.useState(0);
  const body = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    body.current?.scrollTo(0, 0);
    setUnder(0);
  }, [title]);
  return (
    <div className="screen-page">
      <div className="app-topbar" data-scrolled={under > 4 ? "" : undefined} data-named={under > 44 ? "" : undefined}>
        <button ref={backRef} type="button" className="head-button" aria-label={menu ? "Open sidebar" : named ? "Back" : `Close ${title.toLowerCase()}`} onClick={onBack}>
          {menu ? <MenuGlyph /> : <BackGlyph />}
        </button>
        <span className="app-topbar-name" aria-hidden>
          {title}
        </span>
        {tools ?? <span className="w-11 shrink-0" aria-hidden />}
      </div>
      <div ref={body} className="screen-body" onScroll={(e) => setUnder(e.currentTarget.scrollTop)}>
        {children}
      </div>
    </div>
  );
}
