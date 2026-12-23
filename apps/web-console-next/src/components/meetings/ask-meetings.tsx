"use client";

import * as React from "react";
import { CHAT_TEXT_MAX_LENGTH } from "@saas/contracts/chat";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";

/** Ask your meetings (KG-17): a question here is asked in the chat (KH-3), over everything the member can open. */
export function AskMeetings() {
  const { openChat } = useFrame();
  const [question, setQuestion] = React.useState("");
  const text = question.trim();
  return (
    <form
      role="search"
      aria-label="Ask your meetings"
      className="mt-5 flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text) return;
        openChat({ question: text, scope: { kind: "all" } });
        setQuestion("");
      }}
    >
      <input
        type="text"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        maxLength={CHAT_TEXT_MAX_LENGTH}
        placeholder="Ask your meetings: what did we decide about pricing?"
        aria-label="Your question"
        className="h-11 min-w-0 flex-1 rounded-[10px] border-[1.5px] border-input bg-background px-3.5 text-[15px]"
      />
      <Button type="submit" variant="secondary" className="h-11 rounded-[10px] px-4 font-semibold" disabled={!text}>
        Ask
      </Button>
    </form>
  );
}
