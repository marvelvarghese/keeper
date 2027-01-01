"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { useAddPast, useKnowledge, useKnowledgeChange, useMeetingPeople } from "@/components/knowledge/use-knowledge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { offersKnowledge, offersPast, pastQuestion } from "@/lib/knowledge";
import { readKnowledgeOfferDismissed, writeKnowledgeOfferDismissed } from "@/lib/local-state";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/**
 * KE-1: Home offers the member their own People, Companies and Tasks, once.
 * KE-2: then, once, to add the people from meetings they had before. Gone when
 * they say yes or no; Settings has both after that.
 */
export function HomeKnowledge() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const router = useRouter();
  const { toast } = useToast();
  const orgId = workspace.id;
  const knowledge = useKnowledge(orgId);
  const people = useMeetingPeople(orgId);
  const { run, busy } = useKnowledgeChange(orgId);
  const { add, adding } = useAddPast(orgId);
  // Hidden until this device has said whether they were turned down.
  const [dismissed, setDismissed] = React.useState({ make: true, past: true });
  React.useEffect(() => setDismissed({ make: readKnowledgeOfferDismissed(orgId), past: readKnowledgeOfferDismissed(orgId, "past") }), [orgId]);

  const make = async () => {
    try {
      const made = await run(() => client.knowledge.setUp(orgId));
      if (made.pageId) router.push(pagePath(workspace.slug, made.pageId));
    } catch {
      toast("Couldn't make them. Try again.");
    }
  };

  if (offersKnowledge(knowledge.data, dismissed.make)) {
    const dismiss = () => {
      writeKnowledgeOfferDismissed(orgId);
      setDismissed((was) => ({ ...was, make: true }));
    };
    return (
      <Offer
        question={
          people.data?.enabled
            ? "Keep the people and companies you meet, and what you have to do, in databases only you can open"
            : "Keep people, companies and what you have to do in databases only you can open"
        }
        yes="Make them"
        busy={busy}
        onYes={make}
        onNo={dismiss}
      />
    );
  }
  if (!dismissed.past && people.data && offersPast(knowledge.data, people.data)) {
    const dismiss = () => {
      writeKnowledgeOfferDismissed(orgId, "past");
      setDismissed((was) => ({ ...was, past: true }));
    };
    return <Offer question={`${pastQuestion(people.data.past)} to your People and Companies`} yes="Add them" busy={adding} onYes={add} onNo={dismiss} />;
  }
  return null;
}

function Offer({ question, yes, busy, onYes, onNo }: { question: string; yes: string; busy: boolean; onYes: () => Promise<void>; onNo: () => void }) {
  return (
    <section className="home-offer mt-11 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[18px] border-[1.5px] border-input py-4 pl-[22px] pr-3" aria-labelledby="knowledge-heading">
      <h2 id="knowledge-heading" className="min-w-0 flex-1 basis-64 text-[17px] font-semibold [text-wrap:pretty]">
        {question}
      </h2>
      <div className="flex items-center gap-1">
        <Button className="h-11 rounded-full px-5 text-[15px] font-bold" loading={busy} onClick={() => void onYes()}>
          {yes}
        </Button>
        <Button variant="quiet" className="h-11 w-11 rounded-full p-0" aria-label="Not now" disabled={busy} onClick={onNo}>
          <X className="h-[18px] w-[18px]" aria-hidden />
        </Button>
      </div>
    </section>
  );
}
