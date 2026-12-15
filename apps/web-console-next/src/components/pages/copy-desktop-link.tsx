"use client";

import { Monitor } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/toast";
import { desktopLinkForPath, isDesktopApp, isMobileShell } from "@/lib/desktop";

/**
 * "Copy desktop link" (keeper-offline KN-6): inside the desktop app, next to
 * Copy link (which keeps the https address), the `keeper://` form that opens
 * the page in the app. Renders nothing in a browser, nor in the phone app
 * (KG-13), which does not register the scheme. `path` is the app address
 * to link to; the current one when omitted.
 */
export function CopyDesktopLinkItem({ path }: { path?: string }) {
  const { toast } = useToast();
  // Menus render on open, in the browser only: safe to read the window here.
  if (typeof window === "undefined" || !isDesktopApp() || isMobileShell()) return null;
  const link = desktopLinkForPath(path ?? window.location.pathname);
  if (!link) return null;
  return (
    <DropdownMenuItem
      onSelect={() => {
        void navigator.clipboard
          ?.writeText(link)
          .then(() => toast("Desktop link copied"))
          .catch(() => toast("Couldn't copy the link"));
      }}
    >
      <Monitor aria-hidden />
      Copy desktop link
    </DropdownMenuItem>
  );
}
