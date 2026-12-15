"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { usePageActions } from "@/components/pages/use-pages";
import { parseLaunchAction, withoutLaunchAction } from "@/lib/launch-action";
import { useFrame } from "./frame-context";

/**
 * The installed app's shortcuts, done once the workspace is known (KN-5,
 * src/lib/launch-action.ts): `?action=new-page` creates a page through the
 * outbox (so it works offline) and opens it; `?action=search` opens quick
 * find. The action leaves the address first, so a reload does not repeat it.
 */
export function LaunchAction() {
  const { workspace, openSearch } = useFrame();
  const actions = usePageActions(workspace.id, workspace.slug);
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const search = useSearchParams();
  const action = parseLaunchAction(search?.toString());
  const done = React.useRef(false);

  React.useEffect(() => {
    if (!action || done.current) return;
    done.current = true;
    router.replace(`${pathname}${withoutLaunchAction(window.location.search)}`, { scroll: false });
    if (action === "search") openSearch();
    // Opens the new page when it is stored.
    else void actions.create(null);
  }, [action, actions, openSearch, pathname, router]);

  return null;
}
