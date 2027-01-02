"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BlockNoteSchema, createCodeBlockSpec } from "@blocknote/core";
import { codeBlockOptions } from "@blocknote/code-block";
import { createReactBlockSpec, createReactInlineContentSpec } from "@blocknote/react";
import { ColumnBlock, ColumnListBlock } from "@blocknote/xl-multi-column";
import {
  BOOKMARK_BLOCK_CONFIG,
  CALLOUT_BLOCK_CONFIG,
  CODE_BLOCK_DEFAULT_LANGUAGE,
  DATABASE_BLOCK_CONFIG,
  TABLE_OF_CONTENTS_BLOCK_CONFIG,
  MENTION_INLINE_CONFIG,
  PAGE_LINK_INLINE_CONFIG,
  assertKeeperSchema,
  type KeeperCustomBlockType,
  type KeeperCustomInlineType,
} from "@saas/blocks/schema";
import type { GetPageResponse } from "@saas/contracts/pages";
import { FileText, Globe } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { IconPicker } from "@/components/pages/icon-picker";
import { cachedTreePages } from "@/components/pages/use-pages";
import { cn } from "@/lib/cn";
import { pageTitle } from "@/lib/page-tree";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { tableOfContents, tocIndent, type TocEntry } from "@/lib/table-of-contents";
import { useMembers } from "@/lib/use-members";
import { ButtonBlock } from "./button";
import { DateMentionInline } from "./date-mention";
import { EmbedBlock } from "./embed";
import { EquationBlock, InlineEquation } from "./equation";
import { PieceBlock } from "./piece";
import { SyncedBlock } from "./synced-block";
import { withMermaidPreview } from "./mermaid-preview";

function safeHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return rawUrl;
  }
}

function safeHref(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

const CalloutBlock = createReactBlockSpec(CALLOUT_BLOCK_CONFIG, {
  render: function CalloutRender({ block, editor, contentRef }) {
    const [pickerOpen, setPickerOpen] = React.useState(false);
    const emoji = block.props.emoji || "💡";
    const bg = block.props.backgroundColor || "gray";
    const editable = editor.isEditable;

    const handlePick = (next: string | null) => {
      editor.updateBlock(block, {
        props: { emoji: next ?? "💡" },
      });
    };

    return (
      <div
        className="keeper-callout flex w-full items-start gap-3 rounded-[4px] p-4"
        data-callout-bg={bg}
      >
        {editable ? (
          <IconPicker icon={emoji} onPick={handlePick} open={pickerOpen} onOpenChange={setPickerOpen}>
            <button
              type="button"
              contentEditable={false}
              aria-label="Change callout icon"
              className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-lg leading-none hover:bg-hover"
            >
              {emoji}
            </button>
          </IconPicker>
        ) : (
          <span
            contentEditable={false}
            className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center text-lg leading-none"
          >
            {emoji}
          </span>
        )}
        <div className="min-w-0 flex-1" ref={contentRef} />
      </div>
    );
  },
});

const BookmarkBlock = createReactBlockSpec(BOOKMARK_BLOCK_CONFIG, {
  render: function BookmarkRender({ block }) {
    const { url, title, description, siteName } = block.props;
    const href = safeHref(url);
    const host = safeHost(url);
    const label = title || host || "Bookmark";

    const inner = (
      <div className="flex flex-col gap-1 px-3.5 py-3">
        <div className="truncate text-sm font-medium text-foreground">{label}</div>
        {description ? (
          <div className="line-clamp-1 text-xs text-muted-foreground">{description}</div>
        ) : null}
        <div className="flex items-center gap-1.5 text-xs text-faint">
          <Globe className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{siteName || host}</span>
        </div>
      </div>
    );

    if (href) {
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          contentEditable={false}
          className="block w-full rounded-[6px] border border-border bg-transparent no-underline transition-colors hover:bg-hover"
        >
          {inner}
        </a>
      );
    }

    return (
      <div
        contentEditable={false}
        className="w-full rounded-[6px] border border-border bg-transparent"
      >
        {inner}
      </div>
    );
  },
});

const PageLinkInline = createReactInlineContentSpec(PAGE_LINK_INLINE_CONFIG, {
  render: function PageLinkRender({ inlineContent }) {
    const pageId = inlineContent.props.pageId;
    const { workspace } = useFrame();
    const { client } = useSession();
    const qc = useQueryClient();

    const q = useQuery<GetPageResponse>({
      queryKey: qk.page(workspace.id, pageId),
      queryFn: () => client.pages.get(workspace.id, pageId),
      enabled: Boolean(pageId),
      retry: false,
      staleTime: 60_000,
      initialData: () => {
        if (!pageId) return undefined;
        const cached = cachedTreePages(qc, workspace.id).find((p) => p.id === pageId);
        return cached ? { page: cached, breadcrumb: [] } : undefined;
      },
    });

    const target = q.data?.page;
    const trashed = target ? target.trashedAt !== null : false;
    const label = target ? pageTitle(target) : "Untitled";
    const icon = target?.icon ?? null;

    const inner = (
      <>
        {icon ? (
          <span className="shrink-0 text-sm leading-none" aria-hidden>
            {icon}
          </span>
        ) : (
          <FileText className="inline h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
        )}
        <span className={cn(trashed && "line-through")}>{label}</span>
      </>
    );

    if (!pageId) {
      return (
        <span
          contentEditable={false}
          data-page-link-id=""
          className="inline-flex items-center gap-1 rounded-[4px] px-1 py-0.5 align-baseline text-foreground"
        >
          {inner}
        </span>
      );
    }

    return (
      <Link
        href={pagePath(workspace.slug, pageId)}
        contentEditable={false}
        data-page-link-id={pageId}
        data-trashed={trashed ? "true" : undefined}
        className={cn(
          "inline-flex items-center gap-1 rounded-[4px] px-1 py-0.5 align-baseline no-underline transition-colors hover:bg-hover",
          trashed
            ? "text-faint line-through"
            : "text-foreground underline decoration-border underline-offset-2",
        )}
      >
        {inner}
      </Link>
    );
  },
});

/**
 * A person mentioned in the page (KC-8): "@Name" in the accent colour, named
 * from the workspace's members; someone no longer in it reads "@someone".
 */
const MentionInline = createReactInlineContentSpec(MENTION_INLINE_CONFIG, {
  render: function MentionRender({ inlineContent }) {
    const userId = inlineContent.props.userId;
    const { workspace } = useFrame();
    const members = useMembers(workspace.id);
    const member = (members.data ?? []).find((m) => m.subjectId === userId);
    const name = member ? member.displayName?.trim() || member.email || "someone" : "someone";
    return (
      <span
        contentEditable={false}
        data-mention-user-id={userId}
        className="rounded-[4px] px-0.5 font-medium text-accent-foreground"
      >
        @{name}
      </span>
    );
  },
});

// The browser editor's schema: BlockNote's defaults plus the types declared
// in `@saas/blocks/schema`, built from the same configs as pages-worker's
// server editor (`@saas/blocks/server`). One spec per declared custom type (a
// missing or extra key fails typecheck), and the whole schema is checked
// against the declaration when this module is evaluated, so a type in one
// editor and not the other cannot ship: `tests/pages-worker`'s parity test
// loads this module and the server's and compares them. Never `.extend()` the
// result elsewhere; add the block to `@saas/blocks` and here.
// KD-10: an inline database. Loaded only when a page holds one.
const InlineDatabase = React.lazy(() => import("@/components/databases/inline-database"));

const DatabaseBlock = createReactBlockSpec(DATABASE_BLOCK_CONFIG, {
  render: function DatabaseRender({ block, editor }) {
    return (
      <React.Suspense fallback={<p className="text-sm text-faint">Loading the database…</p>}>
        <InlineDatabase databaseId={block.props.databaseId} viewId={block.props.viewId} editable={editor.isEditable} />
      </React.Suspense>
    );
  },
});

/**
 * KB-2: the page's headings as links, live. Clicking one scrolls to it; the
 * list follows every change to the document.
 */
const TableOfContentsBlock = createReactBlockSpec(TABLE_OF_CONTENTS_BLOCK_CONFIG, {
  render: function TableOfContentsRender({ editor }) {
    const [entries, setEntries] = React.useState<TocEntry[]>(() => tableOfContents(editor.document));
    React.useEffect(() => {
      setEntries(tableOfContents(editor.document));
      return editor.onChange(() => setEntries(tableOfContents(editor.document)));
    }, [editor]);

    const go = (id: string) => {
      const root = editor.domElement;
      const target = root?.querySelector(`[data-id="${CSS.escape(id)}"]`);
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    };

    return (
      <nav contentEditable={false} aria-label="Table of contents" className="keeper-toc w-full py-1">
        {entries.length === 0 ? (
          <p className="text-sm text-faint">Add headings to the page and they appear here.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {entries.map((entry) => (
              <li key={entry.id} style={{ paddingLeft: tocIndent(entry, entries) }}>
                <button
                  type="button"
                  onClick={() => go(entry.id)}
                  className="block w-full truncate rounded-[4px] px-1 py-0.5 text-left text-sm text-muted-foreground underline decoration-border underline-offset-2 hover:bg-hover hover:text-foreground"
                >
                  {entry.text}
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>
    );
  },
});

const customBlockSpecs = {
  // A code block in `mermaid` also draws its diagram (lib/mermaid.ts).
  codeBlock: withMermaidPreview(
    createCodeBlockSpec({ ...codeBlockOptions, defaultLanguage: CODE_BLOCK_DEFAULT_LANGUAGE }),
  ),
  callout: CalloutBlock(),
  bookmark: BookmarkBlock(),
  button: ButtonBlock(),
  database: DatabaseBlock(),
  embed: EmbedBlock(),
  equation: EquationBlock(),
  piece: PieceBlock(),
  syncedBlock: SyncedBlock(),
  tableOfContents: TableOfContentsBlock(),
} satisfies Record<KeeperCustomBlockType | "codeBlock", unknown>;

const customInlineContentSpecs = {
  dateMention: DateMentionInline,
  inlineEquation: InlineEquation,
  mention: MentionInline,
  pageLink: PageLinkInline,
} satisfies Record<KeeperCustomInlineType, unknown>;

// Columns (KB-2) come from @blocknote/xl-multi-column (GPL-3.0, used under
// that licence alongside Keeper's AGPL-3.0: design §2.1), on both sides.
export const keeperAppSchema = assertKeeperSchema(
  BlockNoteSchema.create().extend({
    // As `withMultiColumn` adds them (its generic signature does not survive
    // exactOptionalPropertyTypes).
    blockSpecs: { ...customBlockSpecs, column: ColumnBlock, columnList: ColumnListBlock },
    inlineContentSpecs: customInlineContentSpecs,
  }),
  "browser",
);
