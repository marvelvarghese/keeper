"use client";

import * as React from "react";
import * as ToastPrimitive from "@radix-ui/react-toast";

interface ToastItem {
  id: number;
  message: string;
}

interface ToastCtx {
  /** Say one short line at the bottom of the screen. */
  toast: (message: string) => void;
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
  const toast = React.useCallback((message: string) => {
    nextId.current += 1;
    const id = nextId.current;
    setItems((cur) => [...cur, { id, message }]);
  }, []);
  const value = React.useMemo(() => ({ toast }), [toast]);
  return (
    <Ctx.Provider value={value}>
      <ToastPrimitive.Provider swipeDirection="down" duration={3500}>
        {children}
        {items.map((t) => (
          <ToastPrimitive.Root
            key={t.id}
            onOpenChange={(open) => {
              if (!open) setItems((cur) => cur.filter((x) => x.id !== t.id));
            }}
            className="pointer-events-auto flex h-9 max-w-full items-center rounded-full bg-toast px-4 text-sm text-toast-foreground shadow-float data-[state=closed]:animate-fade-out data-[state=open]:animate-toast-in"
          >
            <ToastPrimitive.Title className="truncate">{t.message}</ToastPrimitive.Title>
          </ToastPrimitive.Root>
        ))}
        <ToastPrimitive.Viewport className="pointer-events-none fixed inset-x-0 bottom-0 z-[100] flex flex-col items-center gap-2 px-4 pb-[calc(env(safe-area-inset-bottom)+24px)] outline-none" />
      </ToastPrimitive.Provider>
    </Ctx.Provider>
  );
}
