"use client";

import * as React from "react";
import * as Y from "yjs";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CenteredSkeleton, FieldError } from "@/components/auth/centered";
import { markUnsent, unsentRegistry } from "@/components/app/use-device-sync";
import { isDesktopApp, isMobileShell, QUICK_NOTE_DONE_PATH } from "@/lib/desktop";
import { bindLocalDoc, flushLocalDoc, localDocName } from "@/lib/local-doc";
import { readLastWorkspaceSlug } from "@/lib/local-state";
import {
  InProcessLocks,
  Outbox,
  idbOutboxStore,
  outboxDbName,
  outboxLockName,
  webLocks,
  withMemoryFallback,
} from "@/lib/outbox";
import { outboxFor } from "@/lib/outbox-runtime";
import { createQuickNote, quickNoteWorkspace } from "@/lib/quick-note";
import { pagePath } from "@/lib/routes";
import { APP_SCHEMA_VERSION } from "@/lib/schema-version";
import { useSession } from "@/lib/session";
import { useDropExpiredSession, useProfile, useWorkspaces } from "@/lib/use-account";
import { useRequireAuth } from "@/lib/use-require-auth";

/** How long a save waits for the server before leaving the rest to the app. */
const SEND_WAIT_MS = 6000;

const fallbackLocks = new InProcessLocks();

function online(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

function within<T>(ms: number, work: Promise<T>): Promise<T | "timeout"> {
  return Promise.race([work, new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), ms))]);
}

/**
 * The quick note (keeper-offline KN-6): a title and a text box that become a
 * page at the top of the last workspace, through the outbox, offline too.
 * The desktop app opens it in a small window on Cmd/Ctrl+Shift+K and closes
 * it when it is saved; in a browser, saving opens the new page.
 */
export function QuickNoteScreen() {
  const router = useRouter();
  const { client } = useSession();
  const signedIn = useRequireAuth();
  const workspaces = useWorkspaces(signedIn);
  const profile = useProfile(signedIn);
  useDropExpiredSession(workspaces.error, profile.error);

  const [desktop, setDesktop] = React.useState(false);
  // The quick-note window is the desktop's; in the phone app (KG-13) this is a page.
  React.useEffect(() => setDesktop(isDesktopApp() && !isMobileShell()), []);

  const [title, setTitle] = React.useState("");
  const [body, setBody] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const list = workspaces.data;
  const workspace = list
    ? quickNoteWorkspace(list, readLastWorkspaceSlug(), profile.data?.lastOrgSlug ?? null)
    : null;
  const userId = profile.data?.id ?? null;

  const done = React.useCallback(
    (to: string | null) => {
      if (desktop) window.location.replace(QUICK_NOTE_DONE_PATH);
      else if (to) router.push(to);
    },
    [desktop, router],
  );

  const save = async () => {
    if (!workspace || !userId || busy) return;
    if (!title.trim() && !body.trim()) {
      setError("Write something first.");
      return;
    }
    setBusy(true);
    setError(null);
    const orgId = workspace.id;
    // This window has no frame: unless one is running here, use an outbox of
    // its own on the same store and lock as the app's.
    const shared = outboxFor(orgId);
    const outbox =
      shared ??
      new Outbox({
        orgId,
        store: withMemoryFallback(idbOutboxStore(outboxDbName(userId, orgId))),
        client: client.pages,
        locks: webLocks(typeof navigator === "undefined" ? null : navigator.locks) ?? fallbackLocks,
        lockName: outboxLockName(userId, orgId),
        online,
      });
    try {
      const { seedUpdateForPage } = await import("@saas/blocks/seed");
      const registry = unsentRegistry(userId, orgId);
      const note = await createQuickNote(
        {
          outbox,
          userId,
          orgId,
          seedUpdate: seedUpdateForPage,
          markUnsent: (pageId) => markUnsent(registry, pageId, true),
        },
        { title, body },
      );
      // Online: send it now, so it is on the server when the window closes.
      // Offline (or slow): it stays on the device and the app sends it.
      if (online()) {
        await within(
          SEND_WAIT_MS,
          (async () => {
            await outbox.whenCreated(note.pageId, { failOffline: true });
            if (!registry.list().includes(note.pageId)) return;
            const doc = new Y.Doc();
            const local = bindLocalDoc(localDocName(userId, orgId, note.pageId), doc);
            try {
              await flushLocalDoc({
                doc,
                local,
                save: (update, stateVector) =>
                  client.pages.saveDoc(orgId, note.pageId, { update, stateVector, schemaVersion: APP_SCHEMA_VERSION }),
              });
              markUnsent(registry, note.pageId, false);
            } finally {
              await local.destroy();
              doc.destroy();
            }
          })(),
        ).catch(() => undefined);
      }
      done(pagePath(workspace.slug, note.pageId));
    } catch {
      setError("Couldn't save the note on this device.");
      setBusy(false);
    } finally {
      if (!shared) outbox.dispose();
    }
  };

  if (!signedIn || !list || !workspace || !userId) {
    if (list && list.length === 0) {
      return (
        <main className="p-4">
          <p className="text-sm text-muted-foreground">Make a workspace first, then take notes into it.</p>
        </main>
      );
    }
    if ((workspaces.error || profile.error) && !list) {
      return (
        <main className="p-4">
          <p className="text-sm text-muted-foreground">Couldn&apos;t load your workspace.</p>
          <Button variant="secondary" className="mt-3" onClick={workspaces.reload}>
            Try again
          </Button>
        </main>
      );
    }
    return <CenteredSkeleton />;
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape" && desktop) {
      e.preventDefault();
      done(null);
    }
  };

  return (
    <main className="flex min-h-dvh flex-col gap-2 p-3" onKeyDown={onKeyDown}>
      <h1 className="sr-only">Quick note</h1>
      <Input
        aria-label="Title"
        placeholder="Title"
        value={title}
        autoFocus
        onChange={(e) => setTitle(e.target.value)}
        disabled={busy}
      />
      <textarea
        aria-label="Note"
        placeholder="Write a note…"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        disabled={busy}
        className="min-h-24 w-full flex-1 resize-none rounded-sm border border-input bg-transparent px-2.5 py-2 text-base text-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35 md:text-sm"
      />
      <FieldError id="quick-note-error">{error}</FieldError>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-muted-foreground">In {workspace.name}</span>
        <Button onClick={() => void save()} disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </main>
  );
}
