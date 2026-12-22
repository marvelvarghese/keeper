"use client";

import * as React from "react";
import { createExtension } from "@blocknote/core";
import { createReactBlockSpec, createReactInlineContentSpec } from "@blocknote/react";
import { Plugin, PluginKey } from "prosemirror-state";
import { EQUATION_BLOCK_CONFIG, INLINE_EQUATION_INLINE_CONFIG } from "@saas/blocks/schema";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { inlineEquationBeforeCaret, inlineLatex, renderEquation } from "@/lib/katex";

// Equations (KB-3): a block (`equation`) and an inline one (`inlineEquation`),
// each holding LaTeX in its `latex` prop, drawn with KaTeX (lib/katex.ts runs
// it untrusted, with limits). Clicking one opens a popover with the source
// and a live preview; Enter or leaving it saves, Escape cancels.

/** KaTeX's markup, or a quiet line saying why there is none. */
function Rendered({ latex, display, placeholder }: { latex: string; display: boolean; placeholder: string }) {
  const result = React.useMemo(() => renderEquation(latex, display), [latex, display]);
  if (!result.ok) {
    return <span className="text-sm text-faint">{latex.trim().length === 0 ? placeholder : result.message}</span>;
  }
  // Safe: KaTeX escapes the source and, untrusted, emits no links or raw HTML.
  return <span className="keeper-equation-render" dangerouslySetInnerHTML={{ __html: result.html }} />;
}

/** The source field and its live preview. */
function EquationEditor({
  initial,
  display,
  onDone,
}: {
  initial: string;
  display: boolean;
  /** The new source, or null to leave it as it was. */
  onDone: (latex: string | null) => void;
}) {
  const [draft, setDraft] = React.useState(initial);
  return (
    <div className="flex w-[min(28rem,calc(100vw-32px))] flex-col gap-2 p-2">
      <textarea
        autoFocus
        value={draft}
        aria-label="Equation in LaTeX"
        placeholder={display ? "\\int_0^1 x^2\\,dx" : "x^2"}
        spellCheck={false}
        rows={display ? 3 : 1}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onDone(draft);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onDone(null);
          }
        }}
        className="w-full resize-y rounded-[4px] border border-border bg-transparent px-2 py-1.5 font-mono text-sm text-foreground outline-none focus:border-foreground/40"
      />
      <div className="min-h-7 overflow-x-auto px-1 text-foreground">
        <Rendered latex={draft} display={display} placeholder="Preview" />
      </div>
      <div className="flex justify-end gap-1">
        <button
          type="button"
          onClick={() => onDone(null)}
          className="h-7 rounded-[4px] px-2 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onDone(draft)}
          className="h-7 rounded-[4px] border border-border px-2 text-xs text-foreground hover:bg-hover"
        >
          Done
        </button>
      </div>
    </div>
  );
}

export const EquationBlock = createReactBlockSpec(EQUATION_BLOCK_CONFIG, {
  render: function EquationRender({ block, editor }) {
    const editable = editor.isEditable;
    // A new, empty equation opens for typing.
    const [open, setOpen] = React.useState(() => editable && block.props.latex === "");
    const done = (latex: string | null) => {
      setOpen(false);
      if (latex !== null && latex !== block.props.latex) editor.updateBlock(block, { props: { latex } });
    };
    return (
      <Popover open={open && editable} onOpenChange={(next) => setOpen(next)}>
        <PopoverAnchor asChild>
          <div
            contentEditable={false}
            role={editable ? "button" : undefined}
            tabIndex={editable ? 0 : undefined}
            aria-label={editable ? "Edit equation" : undefined}
            onClick={() => editable && setOpen(true)}
            onKeyDown={(e) => {
              if (editable && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                setOpen(true);
              }
            }}
            className={cn(
              // Clipped to its box (contain: paint): negative kerns and boxes may not draw over the page.
              "keeper-equation w-full overflow-x-auto overflow-y-hidden rounded-[4px] px-2 py-3 text-center [contain:paint]",
              editable && "cursor-pointer hover:bg-hover",
            )}
          >
            <Rendered latex={block.props.latex} display placeholder="Add an equation" />
          </div>
        </PopoverAnchor>
        <PopoverContent align="center" onOpenAutoFocus={(e) => e.preventDefault()}>
          {open ? <EquationEditor initial={block.props.latex} display onDone={done} /> : null}
        </PopoverContent>
      </Popover>
    );
  },
});

export const InlineEquation = createReactInlineContentSpec(INLINE_EQUATION_INLINE_CONFIG, {
  render: function InlineEquationRender({ inlineContent, updateInlineContent, editor }) {
    const editable = editor.isEditable;
    const latex = inlineContent.props.latex;
    const [open, setOpen] = React.useState(() => editable && latex === "");
    const done = (next: string | null) => {
      setOpen(false);
      // One line: a line break in inline LaTeX would break the paragraph's Markdown.
      const line = next === null ? null : inlineLatex(next);
      if (line !== null && line !== latex) {
        updateInlineContent({ type: "inlineEquation", props: { latex: line } });
      }
    };
    return (
      <Popover open={open && editable} onOpenChange={(next) => setOpen(next)}>
        <PopoverAnchor asChild>
          <span
            contentEditable={false}
            data-inline-equation=""
            onClick={() => editable && setOpen(true)}
            // Clipped to its own box (KB-3 review): a negative \\kern or \\raisebox
            // may not draw over the words around it.
            className={cn(
              "keeper-inline-equation inline-block max-h-[4em] max-w-full overflow-hidden rounded-[3px] px-0.5 align-middle [contain:paint]",
              editable && "cursor-pointer hover:bg-hover",
            )}
          >
            <Rendered latex={latex} display={false} placeholder="equation" />
          </span>
        </PopoverAnchor>
        <PopoverContent align="start" onOpenAutoFocus={(e) => e.preventDefault()}>
          {open ? <EquationEditor initial={latex} display={false} onDone={done} /> : null}
        </PopoverContent>
      </Popover>
    );
  },
});

const inlineEquationRuleKey = new PluginKey("keeperInlineEquationRule");

/**
 * Typing shortcuts for equations, added to the editor only once their slash
 * items are on: `$$` and a space at the start of an empty line makes a block
 * equation, and closing `$…$` in text makes an inline one.
 */
export const equationInputRules = createExtension({
  key: "keeperEquationInputRules",
  inputRules: [
    {
      find: /^\$\$\s$/,
      replace: () => ({ type: "equation", props: { latex: "" } }),
    },
  ],
  prosemirrorPlugins: [
    new Plugin({
      key: inlineEquationRuleKey,
      props: {
        handleTextInput(view, from, to, text) {
          if (text !== "$" || from !== to) return false;
          const $from = view.state.doc.resolve(from);
          const parent = $from.parent;
          // Text only: never inside code, and only where the node can hold inline content.
          if (!parent.isTextblock || parent.type.spec.code) return false;
          const nodeType = view.state.schema.nodes["inlineEquation"];
          if (!nodeType) return false;
          const before = parent.textBetween(0, $from.parentOffset, undefined, "\ufffc") + "$";
          const found = inlineEquationBeforeCaret(before);
          if (!found) return false;
          const start = from - (found.length - 1);
          const tr = view.state.tr.replaceWith(start, to, nodeType.create({ latex: found.latex }));
          view.dispatch(tr);
          return true;
        },
      },
    }),
  ],
});
