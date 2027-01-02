"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useFrame } from "@/components/app/frame-context";
import { useToast } from "@/components/ui/toast";
import { notesReady } from "@/lib/notes-ready";
import { pageIdFromPath, pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useInbox } from "@/lib/use-inbox";

/**
 * KG-34: a line at the foot of the screen when a meeting's notes have written
 * themselves, with Open; on the meeting's own page nothing is said and the
 * inbox item is read. The inbox keeps it for whoever was away.
 */
export function NotesReady() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const openPage = pageIdFromPath(usePathname() ?? "");
  const items = useInbox(workspace.id, "unread").data?.items;
  const known = React.useRef<{ orgId: string; ids: ReadonlySet<string> } | null>(null);

  React.useEffect(() => {
    if (!items) return;
    const before = known.current?.orgId === workspace.id ? known.current.ids : null;
    const { say, seen } = notesReady(before, items, openPage);
    known.current = { orgId: workspace.id, ids: new Set([...(before ?? []), ...items.map((i) => i.id)]) };
    const read = (id: string) => client.pages.updateInboxItem(workspace.id, id, { read: true });
    for (const item of say) {
      toast(`Notes are ready: ${item.pageTitle || "Untitled"}`, {
        long: true,
        action: { label: "Open", onSelect: () => router.push(pagePath(workspace.slug, item.pageId)) },
      });
    }
    if (seen.length > 0) {
      void Promise.all(seen.map((item) => read(item.id)))
        .then(() => qc.invalidateQueries({ queryKey: ["inbox", workspace.id] }))
        .catch(() => undefined);
    }
  }, [client, items, openPage, qc, router, toast, workspace.id, workspace.slug]);

  return null;
}
