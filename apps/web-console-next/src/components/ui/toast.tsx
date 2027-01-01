"use client";

import * as React from "react";
import * as ToastPrimitive from "@radix-ui/react-toast";
import { cn } from "@/lib/cn";

/** A toast's one button (KN-5's "Reload"). */
export interface ToastAction {
  label: string;
  onSelect: () => void;
}

export interface ToastOptions {
  action?: ToastAction;
  /** A second button, after the first (KP-10: "Undo" beside "Open"). */
  secondAction?: ToastAction;
  /** Stay until dismissed or acted on, instead of the usual 3.5 seconds. */
  persistent?: boolean;
  /** More than a few words: it wraps, and stays long enough to read and undo (KG-33). */
  long?: boolean;
}

interface ToastItem {
  id: number;
  message: string;
  options: ToastOptions;
}

interface ToastCtx {
  /** Say one short line at the bottom of the screen, with at most two buttons. */
  toast: (message: string, options?: ToastOptions) => void;
}

const Ctx = React.createContext<ToastCtx | null>(null);

export function useToast(): ToastCtx {
  const c = React.useContext(Ctx);
  if (!c) throw new Error("useToast must be used inside ToastProvider");
  return c;
}

/** Toasts: bottom-centre, a dark pill, one line. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const nextId = React.useRef(0);
  const toast = React.useCallback((message: string, options: ToastOptions = {}) => {
    nextId.current += 1;
    const id = nextId.current;
    setItems((cur) => [...cur, { id, message, options }]);
  }, []);
  const value = React.useMemo(() => ({ toast }), [toast]);
  return (
    <Ctx.Provider value={value}>
      <ToastPrimitive.Provider swipeDirection="down" duration={3500}>
        {children}
        {items.map((t) => (
          <ToastPrimitive.Root
            key={t.id}
            duration={t.options.persistent ? Infinity : t.options.long ? 9000 : undefined}
            onOpenChange={(open) => {
              if (!open) setItems((cur) => cur.filter((x) => x.id !== t.id));
            }}
            className={cn(
              "note",
              t.options.long ? "note-long min-h-9 rounded-2xl py-2" : "h-9 rounded-full",
              "pointer-events-auto flex max-w-full items-center gap-3 bg-toast px-4 text-sm text-toast-foreground shadow-float data-[state=closed]:animate-fade-out data-[state=open]:animate-toast-in",
            )}
          >
            <ToastPrimitive.Title className={t.options.long ? "min-w-0 [overflow-wrap:anywhere]" : "truncate"}>{t.message}</ToastPrimitive.Title>
            {t.options.action ? (
              <ToastPrimitive.Action
                altText={t.options.action.label}
                onClick={t.options.action.onSelect}
                className="note-button -mr-1 shrink-0 rounded-full px-2 py-0.5 font-medium underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
              >
                {t.options.action.label}
              </ToastPrimitive.Action>
            ) : null}
            {t.options.secondAction ? (
              <ToastPrimitive.Action
                altText={t.options.secondAction.label}
                onClick={t.options.secondAction.onSelect}
                className="note-button -mr-1 shrink-0 rounded-full px-2 py-0.5 font-medium underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
              >
                {t.options.secondAction.label}
              </ToastPrimitive.Action>
            ) : null}
          </ToastPrimitive.Root>
        ))}
        <ToastPrimitive.Viewport className="notes pointer-events-none fixed inset-x-0 bottom-0 z-[100] flex flex-col items-center gap-2 px-4 pb-[calc(env(safe-area-inset-bottom)+24px)] max-md:pb-[calc(env(safe-area-inset-bottom)+80px)] outline-none" />
      </ToastPrimitive.Provider>
    </Ctx.Provider>
  );
}
