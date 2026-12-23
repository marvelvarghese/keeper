"use client";

// KE-8: the member's page about themselves, and whether Keeper reads it. It is
// read only when they say so.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { KnowledgeResponse } from "@saas/contracts/knowledge";
import { KeeperError } from "@saas/sdk";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { draftProblem } from "@/lib/knowledge";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useQueryClient } from "@tanstack/react-query";

export function AboutMe({ about, canSetUp, busy, run }: { about: NonNullable<KnowledgeResponse["about"]>; canSetUp: boolean; busy: boolean; run: (change: () => Promise<KnowledgeResponse>) => Promise<KnowledgeResponse> }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const { toast } = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const [drafting, setDrafting] = React.useState(false);
  const hint = React.useId();
  if (!about.pageId && !canSetUp) return null;

  const set = (use: boolean) => run(() => client.knowledge.aboutMe(workspace.id, { use })).catch(() => toast("Couldn't save the change"));
  const make = async () => {
    const made = await set(false);
    if (typeof made === "object" && made?.about?.pageId) router.push(pagePath(workspace.slug, made.about.pageId));
  };
  const draft = async () => {
    setDrafting(true);
    try {
      const { pageId } = await client.meetings.draftAboutMe(workspace.id);
      void qc.invalidateQueries({ queryKey: qk.pages(workspace.id) });
      void qc.invalidateQueries({ queryKey: qk.knowledge(workspace.id) });
      router.push(pagePath(workspace.slug, pageId));
    } catch (error) {
      toast(draftProblem(error instanceof KeeperError ? error.code : null));
    } finally {
      setDrafting(false);
    }
  };
  return (
    <section className="mt-8" aria-labelledby="about-me">
      <h3 id="about-me" className="text-sm font-medium">
        {about.pageId ? (
          <Link href={pagePath(workspace.slug, about.pageId)} className="underline decoration-input underline-offset-[3px] hover:decoration-foreground">
            About me
          </Link>
        ) : (
          "About me"
        )}
      </h3>
      <p className="mt-0.5 text-sm text-muted-foreground">A private page about you and your work.</p>
      {about.pageId ? (
        <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-sm touch:min-h-11">
          <input type="checkbox" checked={about.use} disabled={busy} onChange={(e) => void set(e.target.checked)} aria-describedby={hint} className="mt-0.5 h-4 w-4 shrink-0 accent-foreground" />
          <span>
            Use it in my notes and chat
            <span id={hint} className="block text-muted-foreground">
              {about.shared ? "Others can open this page, so Keeper doesn't read it. Share it with no one to use it." : "Keeper reads it when it writes your meeting notes and answers you."}
            </span>
          </span>
        </label>
      ) : null}
      {canSetUp ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {about.pageId ? null : (
            <Button size="sm" variant="secondary" disabled={busy || drafting} onClick={() => void make()}>
              Write it
            </Button>
          )}
          <Button size="sm" variant="secondary" loading={drafting} disabled={busy} onClick={() => void draft()}>
            Draft it from my meetings
          </Button>
        </div>
      ) : null}
    </section>
  );
}
