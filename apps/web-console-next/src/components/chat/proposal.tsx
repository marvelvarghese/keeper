"use client";

import * as React from "react";
import Link from "next/link";
import type { ChatProposalOutcome, ChatProposalPart, ProposedBlock, ProposedText } from "@saas/contracts/chat";
import { Button } from "@/components/ui/button";
import { proposalReaders, proposalTarget, proposalTitle, proposalTrouble } from "@/lib/chat/proposal";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";

export type Decide = (messageId: string, proposalId: string, what: "apply" | "undo") => Promise<ChatProposalOutcome | null>;

/**
 * A change the answer proposes (KH-4): what would be written, drawn from the
 * very blocks and values that are, then Apply; once applied, Undo.
 */
export function Proposal({ part, messageId, slug, enabled, teamspaceName, onDecide, onFollow }: { part: ChatProposalPart; messageId: string; slug: string; enabled: boolean; teamspaceName: (id: string) => string | null; onDecide: Decide; onFollow: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [trouble, setTrouble] = React.useState<string | null>(null);
  const { change, state } = part;
  const target = proposalTarget(part);
  const readers = proposalReaders(part);
  const id = React.useId();
  const card = React.useRef<HTMLElement>(null);
  const decide = async (what: "apply" | "undo") => {
    if (busy) return;
    setBusy(true);
    setTrouble(null);
    const outcome = await onDecide(messageId, part.id, what);
    setBusy(false);
    setTrouble(proposalTrouble(what, outcome));
    // Its button may be gone, and the focus with it.
    setTimeout(() => {
      if (document.activeElement === document.body) card.current?.focus();
    }, 0);
  };
  const note = trouble ?? (part.moved && state === "open" ? proposalTrouble("apply", "changed") : null);
  return (
    <section ref={card} tabIndex={-1} aria-labelledby={id} className="ask-change overflow-hidden rounded-[14px] border text-[14px] outline-none">
      <h3 id={id} className="break-words border-b px-3 py-2 text-[13px] font-medium text-muted-foreground">
        {proposalTitle(part, change.kind === "create_page" && change.teamspaceId ? teamspaceName(change.teamspaceId) : null)}{" "}
        {target ? (
          <Link href={pagePath(slug, target.pageId)} onClick={onFollow} className="font-semibold text-foreground hover:underline">
            {target.title || "Untitled"}
          </Link>
        ) : null}
        {readers ? <span className="block font-semibold text-foreground">{readers}</span> : null}
      </h3>
      {/* All of it, before Apply: nothing is written that was out of sight. */}
      <div className="space-y-3 px-3 py-2.5">
        {change.kind === "add_rows" || change.kind === "update_rows" ? (
          <Rows change={change} />
        ) : (
          <>
            {change.kind === "create_page" ? <p className="text-[17px] font-semibold">{change.title}</p> : null}
            {change.kind === "replace_blocks" ? (
              <div>
                <Label>Before</Label>
                <div className="text-muted-foreground line-through decoration-muted-foreground/40">
                  <ProposedBlocks blocks={change.before} />
                </div>
              </div>
            ) : null}
            <div>
              {change.kind === "replace_blocks" ? <Label>After</Label> : null}
              <ProposedBlocks blocks={change.blocks} />
            </div>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
        <p role="status" className="min-w-0 flex-1 text-[13px] text-muted-foreground">
          {note ?? (state === "applied" ? "Applied" : state === "undone" ? "Undone" : null)}
        </p>
        {state === "open" ? (
          <Button type="button" size="sm" className="touch:h-10" aria-describedby={id} loading={busy} disabled={!enabled} onClick={() => void decide("apply")}>
            Apply
          </Button>
        ) : state === "applied" && part.undo ? (
          <Button type="button" size="sm" variant="secondary" className="touch:h-10" aria-describedby={id} loading={busy} disabled={!enabled} onClick={() => void decide("undo")}>
            Undo
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <p className="mb-1 text-xs font-medium text-faint">{children}</p>;
}

type RowsChange = Extract<ChatProposalPart["change"], { kind: "add_rows" | "update_rows" }>;

function Rows({ change }: { change: RowsChange }) {
  return (
    <ul className="space-y-3">
      {change.rows.map((row) => {
        const shown = "shown" in row ? row.shown : row.shownTo;
        const was = "shownWas" in row ? row.shownWas : null;
        const columns = change.columns.filter((c) => c.id in shown);
        return (
          <li key={row.id}>
            <p className="break-words font-semibold">{row.title || "Untitled"}</p>
            {columns.length > 0 ? (
              <dl className="mt-1 grid grid-cols-[minmax(0,2fr)_minmax(0,5fr)] gap-x-3 gap-y-1 text-[13px]">
                {columns.map((c) => (
                  <React.Fragment key={c.id}>
                    <dt className="break-words text-muted-foreground">{c.name}</dt>
                    <dd className="whitespace-pre-wrap break-words">
                      {was ? (
                        <>
                          <span className="text-muted-foreground">
                            <span className="sr-only">Now </span>
                            {was[c.id] ? <del>{was[c.id]}</del> : "Empty"}
                          </span>
                          <span aria-hidden> → </span>
                          <span className="sr-only">, after </span>
                        </>
                      ) : null}
                      {shown[c.id] || "Empty"}
                    </dd>
                  </React.Fragment>
                ))}
              </dl>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The blocks as they will read. They can hold no link and no image, so neither is drawn. */
export function ProposedBlocks({ blocks }: { blocks: readonly ProposedBlock[] }) {
  let number = 0;
  return (
    <div className="space-y-1.5 break-words leading-[1.5]">
      {blocks.map((block, i) => {
        number = block.type === "numberedListItem" ? number + 1 : 0;
        return <Block key={i} block={block} number={number} />;
      })}
    </div>
  );
}

function Block({ block, number }: { block: ProposedBlock; number: number }) {
  if (block.type === "divider") return <hr />;
  if (block.type === "table") {
    return (
      <div role="group" aria-label="Table" className="overflow-x-auto" tabIndex={0}>
        {/* Within the card while its columns can be read, else to be scrolled. */}
        <table className="w-full table-fixed border-collapse text-left text-[13px]" style={{ minWidth: `${Math.max(0, ...block.content.rows.map((row) => row.cells.length)) * 72}px` }}>
          <tbody>
            {block.content.rows.map((row, r) => (
              <tr key={r} className="border-b align-top">
                {row.cells.map((cell, c) => {
                  const Cell = r === 0 && block.content.headerRows ? "th" : "td";
                  return (
                    <Cell key={c} className="whitespace-pre-wrap break-words px-2 py-1.5 first:pl-0">
                      <Text content={cell} />
                    </Cell>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  const text = <Text content={block.content} />;
  const nested = block.children.length > 0 ? <div className="mt-1.5 pl-5"><ProposedBlocks blocks={block.children} /></div> : null;
  const marked = (mark: React.ReactNode) => (
    <div>
      <div className="flex gap-2">
        <span className="shrink-0 text-muted-foreground">{mark}</span>
        <div className="min-w-0 whitespace-pre-wrap">{text}</div>
      </div>
      {nested}
    </div>
  );
  switch (block.type) {
    case "heading":
      return (
        <div>
          <p role="heading" aria-level={(block.props.level ?? 3) + 3} className={cn("whitespace-pre-wrap font-semibold", block.props.level === 1 ? "text-[17px]" : block.props.level === 2 && "text-[15px]")}>
            {text}
          </p>
          {nested}
        </div>
      );
    case "bulletListItem":
      return marked("•");
    case "numberedListItem":
      return marked(`${number}.`);
    case "checkListItem":
      return marked(<input type="checkbox" checked={block.props.checked === true} disabled aria-label={block.props.checked ? "Done" : "Not done"} className="mt-[3px]" />);
    case "toggleListItem":
      return marked("▸");
    case "callout":
      return <div className="rounded-md bg-hover p-2.5">{marked(block.props.emoji ?? "💡")}</div>;
    case "quote":
      return (
        <blockquote className="border-l-2 pl-3">
          <p className="whitespace-pre-wrap">{text}</p>
          {nested}
        </blockquote>
      );
    case "codeBlock":
      return (
        <pre className="whitespace-pre-wrap break-words rounded-md bg-hover p-2.5 font-mono text-[13px]">
          <code>{block.content.map((t) => t.text).join("")}</code>
        </pre>
      );
    case "paragraph":
      return (
        <div>
          <p className="min-h-[1.5em] whitespace-pre-wrap">{text}</p>
          {nested}
        </div>
      );
  }
}

function Text({ content }: { content: readonly ProposedText[] }) {
  return content.map(({ text, styles }, i) => (
    <span
      key={i}
      className={cn(styles.bold && "font-semibold", styles.italic && "italic", styles.strike && "line-through", styles.underline && "underline", styles.code && "rounded-sm bg-hover px-1 py-0.5 font-mono text-[0.9em]")}
    >
      {text}
    </span>
  ));
}
