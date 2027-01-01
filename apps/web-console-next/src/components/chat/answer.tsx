"use client";

import * as React from "react";
import Link from "next/link";
import { FileText } from "lucide-react";
import type { ChatSourcePart, PublicChatMessage } from "@saas/contracts/chat";
import { answerBlocks, answerPieces, type AnswerBlock, type AnswerInline } from "@saas/blocks/answer";
import { cn } from "@/lib/cn";
import { proposalsOf } from "@/lib/chat/proposal";
import { runFailure, sourceHash, sourceHref, sourcesOf, sourceTitle, textOf, toolsOf } from "@/lib/chat/chat";
import { Proposal, type Decide } from "./proposal";

interface Drawn {
  sources: readonly ChatSourcePart[];
  slug: string;
  /** The page on screen: a source on it moves the page instead of opening it. */
  pageId: string | null;
  onFollow: () => void;
}

/**
 * An answer (KH-3). It is drawn from nodes that have no links and no images
 * (`@saas/blocks/answer`), so what the text says can lead nowhere; the only
 * links are the answer's sources, which the server made.
 */
export function Answer({ message, retry, canDecide, onDecide, teamspaceName, headingOf, ...drawn }: { message: PublicChatMessage; retry: (() => void) | null; canDecide: boolean; onDecide: Decide; teamspaceName: (id: string) => string | null; /** KL-4: what a source's words are under, drawn after its name. */ headingOf?: (pageId: string, blockId: string) => React.ReactNode } & Omit<Drawn, "sources">) {
  const text = textOf(message);
  const tools = toolsOf(message.parts);
  const sources = sourcesOf(message.parts);
  const proposals = proposalsOf(message.parts);
  const running = message.status === "running";
  const failed = message.status === "failed" ? runFailure(message.error) : null;
  const looking = tools.filter((t) => t.status === "running");
  return (
    <div className="ask-answer min-w-0 space-y-2">
      {tools.length > 0 ? (
        running && !text ? (
          <ul className="space-y-1 text-[13px] text-muted-foreground">
            {tools.map((t) => (
              <li key={t.id} className={cn("truncate", t.status === "running" && "animate-pulse motion-reduce:animate-none")}>
                {t.label}
                {t.status === "running" ? "…" : null}
              </li>
            ))}
          </ul>
        ) : (
          <details className="text-[13px] text-muted-foreground">
            <summary className="cursor-pointer rounded-sm hover:text-foreground">{tools.length === 1 ? "Looked in 1 place" : `Looked in ${tools.length} places`}</summary>
            <ul className="mt-1 space-y-1 pl-4">
              {tools.map((t) => (
                <li key={t.id} className="break-words">
                  {t.label}
                  {t.status === "failed" ? " (couldn't be read)" : null}
                </li>
              ))}
            </ul>
          </details>
        )
      ) : null}
      {running && !text && looking.length === 0 ? <p className="animate-pulse text-[13px] text-muted-foreground motion-reduce:animate-none">Thinking…</p> : null}
      {text ? (
        <div className="ask-text space-y-2 break-words text-[15px] leading-[1.55] text-foreground">
          {answerPieces(text).map((piece, i) => (
            <Piece key={i} text={piece} sources={sources} slug={drawn.slug} pageId={drawn.pageId} onFollow={drawn.onFollow} />
          ))}
        </div>
      ) : null}
      {proposals.map((part) => (
        <Proposal key={part.id} part={part} messageId={message.id} slug={drawn.slug} enabled={canDecide && !running} teamspaceName={teamspaceName} onDecide={onDecide} onFollow={drawn.onFollow} />
      ))}
      {message.status === "stopped" ? <p className="text-[13px] text-muted-foreground">Stopped</p> : null}
      {failed ? (
        <p className="text-[13px] text-muted-foreground">
          {failed.text}
          {failed.retry && retry ? (
            <button type="button" onClick={retry} className="ml-1.5 font-medium text-foreground underline underline-offset-2">
              Ask again
            </button>
          ) : null}
        </p>
      ) : null}
      {sources.length > 0 ? (
        <ol aria-label="Sources" className="ask-sources space-y-1 border-t pt-2 text-[13px]">
          {sources.map((s) => (
            <li key={s.n} className="flex gap-2">
              <span className="shrink-0 tabular-nums text-muted-foreground">{s.n}</span>
              <SourceLink source={s} {...drawn} className="min-w-0 truncate font-medium hover:underline">
                <FileText className="hidden h-4 w-4 shrink-0" aria-hidden />
                {sourceTitle(s)}
                {s.blockId && s.ms === undefined ? headingOf?.(s.pageId, s.blockId) : null}
              </SourceLink>
            </li>
          ))}
        </ol>
      ) : message.status === "done" && tools.length > 0 && proposals.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No sources found</p>
      ) : null}
    </div>
  );
}

function SourceLink({ source, slug, pageId, onFollow, className, children, label }: Omit<Drawn, "sources"> & { source: ChatSourcePart; className: string; children: React.ReactNode; label?: string }) {
  return (
    <Link
      href={sourceHref(slug, source)}
      aria-label={label}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const hash = sourceHash(source);
        if (source.pageId === pageId && hash) {
          // Already open: go to the place in it, again when it is the same one.
          e.preventDefault();
          if (window.location.hash === hash) window.dispatchEvent(new HashChangeEvent("hashchange"));
          else window.location.hash = hash;
        }
        onFollow();
      }}
    >
      {children}
    </Link>
  );
}

/** Memoised: while an answer is written, what is already drawn is not parsed again. */
const Piece = React.memo(function Piece({ text, ...drawn }: Drawn & { text: string }) {
  const blocks = React.useMemo(() => answerBlocks(text), [text]);
  return <Blocks blocks={blocks} drawn={drawn} />;
});

interface Draw {
  drawn: Drawn;
}

function Blocks({ blocks, ...draw }: Draw & { blocks: readonly AnswerBlock[] }) {
  return blocks.map((block, i) => <Block key={i} block={block} {...draw} />);
}

function Block({ block, ...draw }: Draw & { block: AnswerBlock }) {
  switch (block.type) {
    case "paragraph":
      return (
        <p>
          <Inline nodes={block.children} {...draw} />
        </p>
      );
    case "heading":
      return (
        <p role="heading" aria-level={Math.min(block.level + 2, 6)} className="pt-1 font-semibold">
          <Inline nodes={block.children} {...draw} />
        </p>
      );
    case "list": {
      const items = block.items.map((item, i) => (
        <li key={i} className={cn("space-y-1", item.checked !== null && "list-none")}>
          {item.checked !== null ? <input type="checkbox" checked={item.checked} disabled aria-label={item.checked ? "Done" : "Not done"} className="float-left -ml-5 mt-[5px]" /> : null}
          <Blocks blocks={item.children} {...draw} />
        </li>
      ));
      return block.ordered ? (
        <ol start={block.start} className="list-decimal space-y-1 pl-6">
          {items}
        </ol>
      ) : (
        <ul className="list-disc space-y-1 pl-5">{items}</ul>
      );
    }
    case "quote":
      return (
        <blockquote className="space-y-2 border-l-2 pl-3 text-muted-foreground">
          <Blocks blocks={block.children} {...draw} />
        </blockquote>
      );
    case "code":
      return (
        <pre className="overflow-x-auto rounded-md bg-hover p-2.5 font-mono text-[13px]" tabIndex={0}>
          <code>{block.text}</code>
        </pre>
      );
    case "table":
      return (
        <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="Table">
          <table className="w-full border-collapse text-left text-[13px]">
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="border-b align-top">
                  {row.map((c, i) => {
                    const Cell = r === 0 ? "th" : "td";
                    return (
                      <Cell key={i} {...(r === 0 ? { scope: "col" as const } : {})} className={cn("px-2 py-1.5 first:pl-0", r === 0 && "font-medium text-muted-foreground")}>
                        <Inline nodes={c} {...draw} />
                      </Cell>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "rule":
      return <hr />;
  }
}

function Inline({ nodes, ...draw }: Draw & { nodes: readonly AnswerInline[] }): React.ReactNode {
  return nodes.map((node, i) => {
    switch (node.type) {
      case "text":
        return <React.Fragment key={i}>{node.text}</React.Fragment>;
      case "strong":
        return (
          <strong key={i} className="font-semibold">
            <Inline nodes={node.children} {...draw} />
          </strong>
        );
      case "em":
        return (
          <em key={i}>
            <Inline nodes={node.children} {...draw} />
          </em>
        );
      case "del":
        return (
          <del key={i}>
            <Inline nodes={node.children} {...draw} />
          </del>
        );
      case "code":
        return (
          <code key={i} className="rounded-sm bg-hover px-1 py-0.5 font-mono text-[13px]">
            {node.text}
          </code>
        );
      case "break":
        return <br key={i} />;
      case "cite": {
        const { sources, ...drawn } = draw.drawn;
        const source = sources.find((s) => s.n === node.n);
        // While it is written the numbers are not the final ones, and it has no sources.
        if (!source) return null;
        return (
          <SourceLink
            key={i}
            source={source}
            {...drawn}
            label={`Source ${source.n}: ${sourceTitle(source)}`}
            className="mx-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-sm bg-hover px-1 align-[1px] text-[11px] font-semibold text-muted-foreground hover:bg-selected hover:text-foreground"
          >
            {source.n}
          </SourceLink>
        );
      }
    }
  });
}
