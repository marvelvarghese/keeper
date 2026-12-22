"use client";

import * as React from "react";
import Link from "next/link";
import { useMutation } from "@tanstack/react-query";
import { MEETING_QUESTION_MAX_LENGTH, type AskMeetingsResponse } from "@saas/contracts/meetings";
import { Button } from "@/components/ui/button";
import { answerParts, askFailure } from "@/lib/meetings/ask";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { localDay } from "@/lib/todos";

/**
 * Ask your meetings (KG-17): a question across the meetings the member can
 * open, answered with links to the pages it came from. The answer lives here
 * only, until the next question or the member leaves.
 */
export function AskMeetings({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const [question, setQuestion] = React.useState("");
  const ask = useMutation<AskMeetingsResponse, unknown, string>({
    mutationFn: (text) => client.meetings.ask(orgId, { question: text, day: localDay(new Date()) }),
  });
  const text = question.trim();

  return (
    <section className="mt-5" aria-label="Ask your meetings">
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text && !ask.isPending) ask.mutate(text);
        }}
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={MEETING_QUESTION_MAX_LENGTH}
          placeholder="Ask your meetings: what did we decide about pricing?"
          aria-label="Your question"
          className="h-11 min-w-0 flex-1 rounded-[10px] border-[1.5px] border-input bg-background px-3.5 text-[15px]"
        />
        <Button type="submit" variant="secondary" className="h-11 rounded-[10px] px-4 font-semibold" loading={ask.isPending} disabled={!text}>
          Ask
        </Button>
      </form>
      <div aria-live="polite">
        {ask.isError ? <p className="mt-3 text-[15px] text-muted-foreground">{askFailure(ask.error)}</p> : null}
        {ask.data && !ask.isPending ? <Answer data={ask.data} slug={slug} /> : null}
      </div>
    </section>
  );
}

function Answer({ data, slug }: { data: AskMeetingsResponse; slug: string }) {
  if (data.answer === null) {
    return <p className="mt-3 text-[15px] text-muted-foreground">There are no meetings with notes or a transcript to answer from yet.</p>;
  }
  return (
    <div className="mt-3 rounded-[18px] bg-sidebar px-[22px] py-[18px]">
      <p className="whitespace-pre-line break-words text-[17px] leading-[1.5]">
        {answerParts(data.answer, data.sources).map((part, i) =>
          "source" in part ? (
            <Link
              key={i}
              href={pagePath(slug, part.source.pageId)}
              aria-label={`Source ${part.source.n}: ${part.source.title || "Untitled meeting"}`}
              className="text-sm font-semibold text-[var(--ink-violet)] hover:underline"
            >
              [{part.source.n}]
            </Link>
          ) : (
            <React.Fragment key={i}>{part.text}</React.Fragment>
          ),
        )}
      </p>
      {data.sources.length > 0 ? (
        <ol aria-label="Meetings this comes from" className="mt-3 space-y-1 border-t pt-3 text-sm">
          {data.sources.map((s) => (
            <li key={s.meetingId} className="flex gap-2">
              <span className="text-muted-foreground">{s.n}.</span>
              <Link href={pagePath(slug, s.pageId)} className="min-w-0 truncate font-semibold hover:underline">
                {s.title || "Untitled meeting"}
              </Link>
              <span className="shrink-0 text-muted-foreground">{s.date}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
