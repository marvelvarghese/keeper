"use client";

import * as React from "react";
import { createReactBlockSpec } from "@blocknote/react";
import { EMBED_BLOCK_CONFIG } from "@saas/blocks/schema";
import { EMBED_ALLOW, EMBED_REFERRER_POLICY, EMBED_SANDBOX, embedFor, frameUrlFor } from "@saas/blocks/embeds";
import { Globe } from "lucide-react";

// An embed (KB-5, design 2.5): a sandboxed frame of an allow-listed
// provider's page. The frame's URL is derived again from the block's `url`
// through the allow-list on every render (`frameUrlFor`); the stored
// `embedUrl` is never framed, since members and agents can write any props.
// A link the allow-list does not take is shown as a plain link, not framed.

/** A link's href if it is http(s), else nothing. */
function safeHref(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** The frame's height in px: the block's own, within bounds, or the provider's. */
export function embedHeight(stored: unknown, providerDefault: number): number {
  const h = typeof stored === "number" && Number.isFinite(stored) && stored > 0 ? stored : providerDefault;
  return Math.min(1200, Math.max(120, Math.round(h)));
}

export const EmbedBlock = createReactBlockSpec(EMBED_BLOCK_CONFIG, {
  render: function EmbedRender({ block }) {
    const { url, title } = block.props;
    const target = embedFor(url);
    const frameUrl = frameUrlFor(block.props);
    const [loaded, setLoaded] = React.useState(false);
    const href = safeHref(url);

    if (!target || !frameUrl) {
      return (
        <div contentEditable={false} className="flex w-full items-center gap-1.5 rounded-[6px] border border-border px-3 py-2 text-sm text-muted-foreground">
          <Globe className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" className="truncate underline decoration-border underline-offset-2">
              {url}
            </a>
          ) : (
            <span className="truncate">This link cannot be embedded</span>
          )}
        </div>
      );
    }

    return (
      <div contentEditable={false} className="keeper-embed w-full">
        <div className="relative w-full overflow-hidden rounded-[6px] border border-border" style={{ height: embedHeight(block.props.height, target.height) }}>
          {!loaded ? (
            <div className="absolute inset-0 flex items-center justify-center text-sm text-faint">{target.providerName}</div>
          ) : null}
          <iframe
            src={frameUrl}
            title={title || target.providerName}
            sandbox={EMBED_SANDBOX}
            allow={EMBED_ALLOW}
            referrerPolicy={EMBED_REFERRER_POLICY}
            loading="lazy"
            allowFullScreen
            onLoad={() => setLoaded(true)}
            className="relative h-full w-full border-0"
          />
        </div>
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="mt-1 block truncate text-xs text-faint hover:text-muted-foreground">
            {title || target.providerName}
          </a>
        ) : null}
      </div>
    );
  },
});
