import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatPart, PublicChatMessage } from "@saas/contracts/chat";
import { Answer } from "@web-console-next/components/chat/answer";

const PAGE = `pg_${"a".repeat(32)}`;
const draw = (text: string, more: Partial<PublicChatMessage> = {}, others: ChatPart[] = []): string =>
  renderToStaticMarkup(
    React.createElement(Answer, {
      message: { id: "msg_a", seq: 2, role: "assistant", parts: [{ type: "text", text }, ...others], status: "done", error: null, tokens: 0, createdAt: "", ...more },
      slug: "acme",
      pageId: null,
      onFollow: () => undefined,
      retry: null,
      canDecide: true,
      onDecide: () => Promise.resolve(null),
      teamspaceName: () => null,
    }),
  );
const source: ChatPart = { type: "source", n: 1, kind: "page", pageId: PAGE, title: "Plan", blockId: "b1" };

describe("an answer as it is drawn (KH-3)", () => {
  it("links its sources, and nothing else", () => {
    const html = draw("Due in March [1], see [this](https://evil.example) ![x](https://evil.example/p.png) <img src=https://evil.example>", {}, [source]);
    expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual([`/w/acme/p/${PAGE}#block-b1`, `/w/acme/p/${PAGE}#block-b1`]);
    expect(html).toContain("Source 1: Plan");
    expect(html).not.toContain("<img");
  });

  it("shows no number that has no source, wherever in a long answer it is", () => {
    for (const text of ["Agreed [77].", "Agreed [1, 77].", `${"    "}${"word ".repeat(800)}\n\n2.     agreed [77]`]) {
      const html = draw(text, {}, [source]).replace(/<pre[^]*?<\/pre>/g, "").replace(/<code[^]*?<\/code>/g, "");
      expect(html).not.toContain("77");
    }
  });

  it("has nothing to follow or load while it is written, and leaves the numbers out", () => {
    const html = draw("Due [3] https://evil.example ![x](https://evil.example/p.png) [a](//evil.example", { status: "running" });
    expect(html).not.toMatch(/<a |<img|\[3\]|src=/);
  });

  it("says when it ended early, and when nothing was found", () => {
    expect(draw("So far", { status: "stopped" })).toContain("Stopped");
    expect(draw("", { status: "failed", error: "interrupted" })).toContain("Something went wrong");
    expect(draw("Nothing about that.", {}, [{ type: "tool", id: "t", name: "search_pages", label: "Searching", status: "done" }])).toContain("No sources found");
  });
});

it("a proposal is drawn as what would be written, with no link but to what it changes, and Apply once the answer is over", () => {
  const change = {
    kind: "append", pageId: "pg_" + "a".repeat(32), title: "Plan", seq: 1,
    blocks: [{ type: "paragraph", props: {}, content: [{ type: "text", text: "See https://evil.example <img src=x>", styles: { bold: true } }], children: [] }, { type: "checkListItem", props: { checked: true }, content: [{ type: "text", text: "Call", styles: {} }], children: [] }],
  } as const;
  const part = { type: "proposal", id: "p1", state: "open", change } as unknown as ChatPart;
  const html = draw("Here.", {}, [part]);
  expect(html.match(/<a [^>]*href="[^"]*"/g)).toEqual([expect.stringContaining(`/w/acme/p/${change.pageId}`)]);
  expect(html).toContain("See https://evil.example &lt;img src=x&gt;");
  expect(html).not.toContain("<img");
  expect(html).toMatch(/<button(?![^>]* disabled="")[^>]*>Apply/);
  expect(draw("Here.", { status: "running" }, [part])).toMatch(/<button[^>]* disabled=""[^>]*>Apply/);
  expect(draw("Here.", {}, [{ ...part, state: "applied", undo: { seq: 2 } } as unknown as ChatPart])).toContain("Undo");
  expect(draw("Here.", {}, [{ ...part, state: "applied" } as unknown as ChatPart])).not.toContain("<button");
});
