"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { useKnowledge, useKnowledgeChange } from "@/components/knowledge/use-knowledge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { offersKnowledge } from "@/lib/knowledge";
import { readKnowledgeOfferDismissed, writeKnowledgeOfferDismissed } from "@/lib/local-state";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/**
 * KE-1: Home offers the member their own People, Companies and Tasks, once.
 * Gone when they are made or the member says no; Settings has them after that.
 */
export function HomeKnowledge() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const router = useRouter();
  const { toast } = useToast();
  const knowledge = useKnowledge(workspace.id);
  const { run, busy } = useKnowledgeChange(workspace.id);
  const [dismissed, setDismissed] = React.useState(true);
  React.useEffect(() => setDismissed(readKnowledgeOfferDismissed(workspace.id)), [workspace.id]);
  if (!offersKnowledge(knowledge.data, dismissed)) return null;

  const make = async () => {
    try {
      const made = await run(() => client.knowledge.setUp(workspace.id));
      if (made.pageId) router.push(pagePath(workspace.slug, made.pageId));
    } catch {
      toast("Couldn't make them. Try again.");
    }
  };
  const dismiss = () => {
    writeKnowledgeOfferDismissed(workspace.id);
    setDismissed(true);
  };

  return (
    <section className="mt-11 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[18px] border-[1.5px] border-input py-4 pl-[22px] pr-3" aria-labelledby="knowledge-heading">
      <h2 id="knowledge-heading" className="min-w-0 flex-1 basis-64 text-[17px] font-semibold [text-wrap:pretty]">
        Keep the people, companies and tasks from your work in databases only you can open
      </h2>
      <div className="flex items-center gap-1">
        <Button className="h-11 rounded-full px-5 text-[15px] font-bold" loading={busy} onClick={() => void make()}>
          Make them
        </Button>
        <Button variant="quiet" className="h-11 w-11 rounded-full p-0" aria-label="Not now" disabled={busy} onClick={dismiss}>
          <X className="h-[18px] w-[18px]" aria-hidden />
        </Button>
      </div>
    </section>
  );
}
