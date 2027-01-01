"use client";

import * as React from "react";
import { FEWEST, headingRead, headingsShown, lineAt, lineHeight, type PageHeading } from "@/lib/phone/headings";
import { reducedMotion, runSpring, type Spring } from "@/lib/phone/spring";

interface Found extends PageHeading {
  el: HTMLElement;
}

const PAGE_SPRING: Spring = { response: 0.4, damping: 0.92 };

/** Where a heading comes to rest under the top of the page, in px. */
const REST = 20;
/** What lies over the top of the page: a phone's header. */
function covered(page: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(page).scrollPaddingTop) || 0;
}
/** A heading this far down the page or higher is the one being read. */
const READ = 120;
/** The lines take at most this much of the page's height. */
const PART = 0.6;

function find(scope: HTMLElement): Found[] {
  return [...scope.querySelectorAll<HTMLElement>('[data-content-type="heading"]')].flatMap((el) => {
    const text = el.textContent?.trim() ?? "";
    // Not one that is hidden: the other notes of a meeting, a closed toggle.
    if (!text || el.getClientRects().length === 0) return [];
    // The editor writes no level for the first.
    return [{ el, text, level: Number(el.dataset.level ?? 1) }];
  });
}

function same(a: readonly Found[], b: readonly Found[]): boolean {
  return a.length === b.length && a.every((h, i) => h.el === b[i]!.el && h.text === b[i]!.text && h.level === b[i]!.level);
}

/** The highlighter goes over the heading once. On the element, not in the document. */
function sweep(el: HTMLElement) {
  if (reducedMotion()) return;
  const ink = getComputedStyle(el).getPropertyValue("--ink-mark").trim();
  if (!ink) return;
  const image = `linear-gradient(${ink}, ${ink})`;
  const at = { backgroundImage: image, backgroundRepeat: "no-repeat" };
  el.animate?.(
    [
      { ...at, backgroundSize: "0% 100%", backgroundPosition: "0 0", offset: 0 },
      { ...at, backgroundSize: "100% 100%", backgroundPosition: "0 0", offset: 0.35 },
      { ...at, backgroundSize: "100% 100%", backgroundPosition: "100% 0", offset: 0.6 },
      { ...at, backgroundSize: "0% 100%", backgroundPosition: "100% 0", offset: 1 },
    ],
    { duration: 1300, easing: "ease-in-out" },
  );
}

/**
 * The headings of a long page as lines at its right edge (keeper-phones
 * KZ-3). A thumb sliding along them shows their names and moves the page; a
 * mouse over them shows the names, and a click goes there. For a screen
 * reader and the keyboard it is a list, one stop for Tab, then the arrows.
 */
export function HeadingRail({ scope }: { scope: React.RefObject<HTMLElement | null> }) {
  const [all, setAll] = React.useState<Found[]>([]);
  const [room, setRoom] = React.useState(0);
  const [read, setRead] = React.useState(0);
  const [open, setOpen] = React.useState(false);
  const lines = React.useRef<HTMLDivElement>(null);
  const list = React.useRef<HTMLOListElement>(null);
  const stop = React.useRef<(() => void) | null>(null);
  /** The one gone to, and where the page came to rest: the last headings of a page never reach its top. */
  const went = React.useRef<{ index: number; top: number } | null>(null);
  const held = React.useRef<number | null>(null);

  const shown = React.useMemo(() => headingsShown(all, room), [all, room]);
  const shownRef = React.useRef(shown);
  shownRef.current = shown;

  React.useEffect(() => {
    const root = scope.current;
    const page = root?.closest<HTMLElement>("[data-page-scroll]");
    if (!root || !page) return;
    let timer = 0;
    let frame = 0;
    const look = () => {
      const next = find(root);
      setAll((cur) => (same(cur, next) ? cur : next));
      setRoom(Math.round(page.clientHeight * PART));
    };
    // Every key typed changes the page: once it rests is enough.
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(look, 250);
    };
    const follow = () => {
      frame = 0;
      const headings = shownRef.current;
      if (headings.length === 0) return;
      if (went.current && Math.abs(page.scrollTop - went.current.top) < 4) return setRead(went.current.index);
      if (held.current !== null || stop.current) return;
      went.current = null;
      const from = page.getBoundingClientRect().top + covered(page);
      setRead(
        headingRead(
          headings.map((h) => h.el.getBoundingClientRect().top - from),
          READ,
        ),
      );
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(follow);
    };
    // The reader takes the page over from a jump still under way.
    const taken = (e?: Event) => {
      if (e?.target instanceof Element && e.target.closest(".heading-rail")) return;
      stop.current?.();
      stop.current = null;
    };
    look();
    const changes = new MutationObserver(later);
    changes.observe(root, { childList: true, subtree: true, characterData: true });
    const sizes = new ResizeObserver(later);
    sizes.observe(root);
    sizes.observe(page);
    page.addEventListener("scroll", onScroll, { passive: true });
    page.addEventListener("wheel", taken, { passive: true });
    page.addEventListener("touchstart", taken, { passive: true });
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      changes.disconnect();
      sizes.disconnect();
      page.removeEventListener("scroll", onScroll);
      page.removeEventListener("wheel", taken);
      page.removeEventListener("touchstart", taken);
      taken();
    };
  }, [scope]);

  const go = (index: number, last: boolean) => {
    const page = scope.current?.closest<HTMLElement>("[data-page-scroll]");
    const heading = shown[index];
    if (!page || !heading) return;
    const from = page.scrollTop;
    const to = Math.max(0, Math.min(page.scrollHeight - page.clientHeight, from + heading.el.getBoundingClientRect().top - page.getBoundingClientRect().top - covered(page) - REST));
    went.current = { index, top: to };
    setRead(index);
    stop.current?.();
    stop.current = null;
    const there = () => {
      stop.current = null;
      if (last) sweep(heading.el);
    };
    if (reducedMotion() || Math.abs(to - from) < 1) {
      page.scrollTop = to;
      there();
    } else stop.current = runSpring({ x: from, v: 0 }, to, PAGE_SPRING, (y) => (page.scrollTop = y), there);
  };

  const under = (e: React.PointerEvent) => {
    const box = lines.current?.getBoundingClientRect();
    return box ? lineAt(e.clientY, box.top, box.height, shown.length) : -1;
  };
  const lift = (e: React.PointerEvent) => {
    if (held.current === null) return;
    const index = held.current;
    held.current = null;
    if (e.pointerType !== "mouse") setOpen(false);
    if (e.type === "pointerup") go(index, true);
  };

  if (shown.length < FEWEST) return null;
  const each = lineHeight(shown.length, room);

  return (
    <nav aria-label="Headings on this page" data-no-pull="" data-open={open ? "" : undefined} className="heading-rail">
      <div className="heading-rail-box">
        <div
          ref={lines}
          aria-hidden
          className="heading-rail-lines"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // The finger has just left: `lift` does not come, and the next press starts anew.
            }
            const index = under(e);
            held.current = index;
            setOpen(true);
            navigator.vibrate?.(8);
            go(index, false);
          }}
          onPointerMove={(e) => {
            if (held.current === null) return;
            const index = under(e);
            if (index === held.current) return;
            held.current = index;
            navigator.vibrate?.(6);
            go(index, false);
          }}
          onPointerUp={lift}
          onPointerCancel={lift}
          onContextMenu={(e) => e.preventDefault()}
        >
          {shown.map((h, i) => (
            <i key={i} style={{ height: each }} data-small={h.level > 2 ? "" : undefined} data-read={i === read ? "" : undefined} />
          ))}
        </div>
        <ol
          ref={list}
          className="heading-rail-names"
          onKeyDown={(e) => {
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (step === 0) return;
            e.preventDefault();
            const names = [...(list.current?.querySelectorAll("button") ?? [])];
            names[Math.max(0, Math.min(names.length - 1, names.indexOf(document.activeElement as HTMLButtonElement) + step))]?.focus();
          }}
        >
          {shown.map((h, i) => (
            <li key={i}>
              <button
                type="button"
                tabIndex={i === read ? 0 : -1}
                aria-current={i === read ? "location" : undefined}
                style={{ paddingLeft: 12 + (Math.min(3, h.level) - 1) * 12 }}
                onClick={() => {
                  go(i, true);
                  setOpen(false);
                }}
              >
                {h.text}
              </button>
            </li>
          ))}
        </ol>
      </div>
    </nav>
  );
}
