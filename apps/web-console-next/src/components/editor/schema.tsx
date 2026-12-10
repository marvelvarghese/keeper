"use client";

import * as React from "react";
import {
  BlockNoteSchema,
  createCodeBlockSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
} from "@blocknote/core";
import { codeBlockOptions } from "@blocknote/code-block";
import { createReactBlockSpec, createReactInlineContentSpec } from "@blocknote/react";
import {
  BOOKMARK_BLOCK_CONFIG,
  CALLOUT_BLOCK_CONFIG,
  PAGE_LINK_INLINE_CONFIG,
  type KeeperBlockType,
  type KeeperInlineType,
} from "@saas/blocks/schema";
import { FileText, Globe } from "lucide-react";
import { IconPicker } from "@/components/pages/icon-picker";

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
    return (
      <span
        contentEditable={false}
        data-page-link-id={pageId}
        className="inline-flex items-center gap-1 rounded-[4px] px-1 py-0.5 align-baseline text-foreground underline decoration-border underline-offset-2 hover:bg-hover"
      >
        <FileText className="inline h-3.5 w-3.5 shrink-0 text-faint" />
        <span>Untitled</span>
      </span>
    );
  },
});

// Exhaustiveness check against `@saas/blocks/schema`: adding a block or inline
// type to `KEEPER_BLOCK_TYPES` / `KEEPER_INLINE_TYPES` without registering it
// here fails `typecheck`.
const customBlockSpecs = {
  codeBlock: createCodeBlockSpec(codeBlockOptions),
  callout: CalloutBlock(),
  bookmark: BookmarkBlock(),
};

const customInlineContentSpecs = {
  pageLink: PageLinkInline,
};

const _allBlockSpecs = {
  ...defaultBlockSpecs,
  ...customBlockSpecs,
} satisfies Record<KeeperBlockType, unknown>;

const _allInlineSpecs = {
  ...defaultInlineContentSpecs,
  ...customInlineContentSpecs,
} satisfies Record<KeeperInlineType, unknown>;

void _allBlockSpecs;
void _allInlineSpecs;

export const keeperAppSchema = BlockNoteSchema.create().extend({
  blockSpecs: customBlockSpecs,
  inlineContentSpecs: customInlineContentSpecs,
});
