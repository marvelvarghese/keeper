"use client";

import * as React from "react";
import { CalendarDays, Home, MessageCircle, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { PLACES, placeUnder, type PlaceId } from "@/lib/phone/places";

const ICONS: Record<PlaceId, LucideIcon> = { home: Home, meetings: CalendarDays, ask: MessageCircle };

/** Held this long without moving, the button opens under the thumb. */
const HOLD_MS = 260;

/**
 * Home, Meetings and Ask behind one button (keeper-phones KZ-2, the owner's
 * wish: hidden most of the time, shown when needed). A tap opens it over the
 * row beside it; or press, slide to a name and let go. It closes on a choice,
 * a tap elsewhere, Escape, or when the page moves.
 */
export function PlaceNav({
  current,
  waiting,
  onPlace,
  className,
}: {
  current: PlaceId | null;
  /** A recording waits for its notes: a yellow dot on Meetings. */
  waiting: boolean;
  onPlace: (place: PlaceId) => void;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [under, setUnder] = React.useState<PlaceId | null>(null);
  const nav = React.useRef<HTMLElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const row = React.useRef<HTMLDivElement>(null);
  const press = React.useRef<{ id: number; x: number; y: number; timer: number; sliding: boolean; moved: boolean } | null>(null);
  const slid = React.useRef(false);
  const Icon = ICONS[current ?? "home"];

  const close = React.useCallback(() => {
    if (row.current?.contains(document.activeElement)) button.current?.focus({ preventScroll: true });
    setOpen(false);
    setUnder(null);
  }, []);
  const choose = (place: PlaceId) => {
    close();
    onPlace(place);
  };

  React.useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!(e.target instanceof Node && nav.current?.contains(e.target))) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      close();
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("scroll", away, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("scroll", away, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, close]);

  const point = (x: number) => {
    const box = row.current?.parentElement?.parentElement?.getBoundingClientRect();
    if (!box) return;
    const next = placeUnder(x, box.left, box.width);
    if (next !== under) navigator.vibrate?.(6);
    setUnder(next);
  };
  const slide = () => {
    const p = press.current;
    if (!p || p.sliding) return;
    p.sliding = true;
    navigator.vibrate?.(10);
    setOpen(true);
  };
  const end = (e: React.PointerEvent) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    window.clearTimeout(p.timer);
    press.current = null;
    if (!p.sliding) return;
    slid.current = true; // the click that follows is this press, not a tap
    window.setTimeout(() => (slid.current = false), 80);
    if (e.type === "pointercancel") close();
    else if (p.moved && under) choose(under);
  };

  return (
    <nav ref={nav} aria-label="Places" data-no-pull="" data-open={open ? "" : undefined} className={cn("place-nav", className)}>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-label={waiting ? "Home, Meetings or Ask. A recording waits for notes" : "Home, Meetings or Ask"}
        className="place-nav-button"
        onClick={(e) => {
          if (slid.current) return;
          setOpen(true);
          // From the keyboard or a screen reader the names come next.
          if (e.detail === 0) window.setTimeout(() => row.current?.querySelector<HTMLElement>("[aria-current], button")?.focus(), 0);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // The finger has just left: no press.
          }
          press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, sliding: false, moved: false, timer: window.setTimeout(slide, HOLD_MS) };
        }}
        onPointerMove={(e) => {
          const p = press.current;
          if (!p || p.id !== e.pointerId) return;
          if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 9) return;
          p.moved = true;
          slide();
          point(e.clientX);
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onContextMenu={(e) => e.preventDefault()}
      >
        <Icon className="h-[23px] w-[23px]" strokeWidth={1.9} aria-hidden />
        {waiting ? <span className="place-nav-dot right-[11px] top-[11px]" aria-hidden /> : null}
      </button>
      <div ref={row} className="place-nav-row" inert={!open}>
        {PLACES.map(({ id, label }) => {
          const PlaceIcon = ICONS[id];
          return (
            <button key={id} type="button" aria-current={id === current ? "page" : undefined} data-under={under === id ? "" : undefined} onClick={() => choose(id)}>
              <PlaceIcon className="h-[21px] w-[21px]" strokeWidth={1.9} aria-hidden />
              {label}
              {id === "meetings" && waiting ? (
                <>
                  <span className="place-nav-dot left-[calc(50%-30px)] top-2" aria-hidden />
                  <span className="sr-only">, a recording waits for notes</span>
                </>
              ) : null}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
