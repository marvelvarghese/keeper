"use client";

import * as React from "react";
import { Globe } from "lucide-react";
import type { PublicPage } from "@saas/sdk";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { publishErrorMessage, publishView } from "@/lib/public-page";
import { useSession } from "@/lib/session";
import { PUBLISH_OFF } from "@/lib/workspace-settings";

/**
 * KS-10 (design §4): the Share dialog's Publish tab. "Publish to web"; once
 * published, the address with Copy, "Allow search engines" (off) and
 * "Unpublish". Someone below full access sees whether it is published, not
 * the controls. KT-5: with publishing turned off for the workspace there is
 * no new link; one that is there can still be taken down.
 */
export function PublishPanel({ page, canPublish, turnedOff = false }: { page: PublicPage; canPublish: boolean; turnedOff?: boolean }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const { toast } = useToast();
  const [link, setLink] = React.useState<{ slug: string; indexable: boolean } | null | undefined>(undefined);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let live = true;
    client.pages
      .publicLink(workspace.id, page.id)
      .then((res) => live && setLink(res.publicLink))
      .catch(() => live && setLink(null));
    return () => {
      live = false;
    };
  }, [client, workspace.id, page.id]);

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const view = publishView(link, canPublish, origin);

  const run = async (action: () => Promise<{ slug: string; indexable: boolean } | null>) => {
    setBusy(true);
    setError(null);
    try {
      setLink(await action());
    } catch (err) {
      const e = err as { status?: number; code?: string };
      setError(publishErrorMessage(e.status, e.code));
    } finally {
      setBusy(false);
    }
  };
  const publish = (indexable?: boolean) =>
    run(async () => (await client.pages.publish(workspace.id, page.id, indexable === undefined ? {} : { indexable })).publicLink);
  const unpublish = () =>
    run(async () => {
      await client.pages.unpublish(workspace.id, page.id);
      return null;
    });

  if (view.kind === "loading") return <p className="px-1 py-6 text-center text-[13px] text-muted-foreground">Loading…</p>;

  if (view.kind === "unpublished") {
    return (
      <div className="space-y-3 py-2">
        <div className="flex items-start gap-2 text-[13px] text-muted-foreground">
          <Globe className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>Anyone with the link can read this page and the pages under it, without signing in. Restricted pages stay private.</p>
        </div>
        {turnedOff ? (
          <p className="text-[13px] text-muted-foreground">{PUBLISH_OFF}</p>
        ) : view.canPublish ? (
          <Button className="w-full" disabled={busy} onClick={() => publish()}>
            Publish to web
          </Button>
        ) : (
          <p className="text-[13px] text-muted-foreground">Not published. Someone with full access can publish it.</p>
        )}
        {error ? <p role="alert" className="text-[13px] text-destructive">{error}</p> : null}
      </div>
    );
  }

  return (
    <div className="space-y-3 py-2">
      <div className="flex items-center gap-2">
        <input
          readOnly
          aria-label="Public address"
          value={view.url}
          onFocus={(e) => e.currentTarget.select()}
          className="h-8 min-w-0 flex-1 rounded-sm border border-border bg-muted px-2 text-[13px]"
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            void navigator.clipboard?.writeText(view.url).then(() => toast("Link copied"));
          }}
        >
          Copy
        </Button>
      </div>
      {view.canPublish ? (
        <>
          <label className="flex items-center justify-between gap-3 text-[13px]">
            <span>
              Allow search engines
              <span className="block text-muted-foreground">Off: the page asks search engines not to list it.</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={view.indexable}
              disabled={busy || (turnedOff && !view.indexable)}
              onChange={(e) => publish(e.currentTarget.checked)}
              className="h-4 w-4 accent-foreground"
            />
          </label>
          <Button variant="secondary" className="w-full" disabled={busy} onClick={unpublish}>
            Unpublish
          </Button>
        </>
      ) : (
        <p className="text-[13px] text-muted-foreground">Published to the web.</p>
      )}
      {error ? <p role="alert" className="text-[13px] text-destructive">{error}</p> : null}
    </div>
  );
}
