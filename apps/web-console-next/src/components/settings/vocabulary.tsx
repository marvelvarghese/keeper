"use client";

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { VOCABULARY_OWN_MAX, VOCABULARY_WORKSPACE_MAX, type VocabularyResponse } from "@saas/contracts/meetings";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { termsFromText, termsProblem } from "@/lib/meetings/vocabulary";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { Field } from "./field";

/**
 * Names and terms transcripts should spell as given (KV-3): the member's own,
 * and the workspace's, which owners and admins change and everyone else reads.
 */
export function VocabularySettings({ orgId }: { orgId: string }) {
  const { client } = useSession();
  const vocabulary = useQuery<VocabularyResponse>({
    queryKey: qk.meetingVocabulary(orgId),
    queryFn: () => client.meetings.prefs.getVocabulary(orgId),
  });
  if (vocabulary.isLoading) return <Skeleton className="h-24 w-full max-w-[420px]" aria-busy />;
  if (!vocabulary.data) return <p className="text-sm text-muted-foreground">Couldn&apos;t load your vocabulary.</p>;
  const { own, workspace, canEditWorkspace } = vocabulary.data;
  return (
    <>
      <TermsField
        orgId={orgId}
        whose="own"
        label="Your vocabulary"
        help="Names, products and acronyms, one a line. Meetings you record are transcribed with these spellings."
        terms={own}
        max={VOCABULARY_OWN_MAX}
      />
      {canEditWorkspace ? (
        <TermsField
          orgId={orgId}
          whose="workspace"
          label="Workspace vocabulary"
          help="The same, for every meeting recorded in this workspace. Everyone in it can see these."
          terms={workspace}
          max={VOCABULARY_WORKSPACE_MAX}
        />
      ) : workspace.length > 0 ? (
        <Field label="Workspace vocabulary">
          <p className="max-w-[420px] text-sm">{workspace.join(", ")}</p>
          <p className="mt-1.5 text-sm text-muted-foreground">Owners and admins change these.</p>
        </Field>
      ) : null}
    </>
  );
}

function TermsField({
  orgId,
  whose,
  label,
  help,
  terms,
  max,
}: {
  orgId: string;
  whose: "own" | "workspace";
  label: string;
  help: string;
  terms: readonly string[];
  max: number;
}) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const id = React.useId();
  const saved = terms.join("\n");
  // Null while the box shows what is saved.
  const [draft, setDraft] = React.useState<string | null>(null);
  const next = termsFromText(draft ?? saved);
  const problem = termsProblem(next, max);
  const changed = next.join("\n") !== saved;
  const save = useMutation({
    mutationFn: () => client.meetings.prefs.putVocabulary(orgId, whose, next),
    onSuccess: (data) => {
      qc.setQueryData(qk.meetingVocabulary(orgId), data);
      setDraft(null);
      toast("Vocabulary saved");
    },
    onError: () => toast("Couldn't save the vocabulary"),
  });

  return (
    <Field label={label} htmlFor={id}>
      <textarea
        id={id}
        rows={4}
        value={draft ?? saved}
        onChange={(e) => setDraft(e.target.value)}
        aria-describedby={`${id}-help`}
        aria-invalid={problem !== null}
        spellCheck={false}
        className="w-full max-w-[420px] rounded-md border bg-background px-2.5 py-2 text-base leading-normal md:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p id={`${id}-help`} className={problem ? "mt-1 text-sm text-destructive" : "mt-1 text-sm text-muted-foreground"} role={problem ? "alert" : undefined}>
        {problem ?? `${help} ${next.length} of ${max}.`}
      </p>
      {changed ? (
        <div className="mt-2 flex gap-2">
          <Button size="sm" disabled={problem !== null} loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
          <Button size="sm" variant="quiet" disabled={save.isPending} onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </div>
      ) : null}
    </Field>
  );
}
