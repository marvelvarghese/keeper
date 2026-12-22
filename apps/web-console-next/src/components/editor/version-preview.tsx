"use client";

import "@blocknote/mantine/style.css";
import "./editor.css";

import * as React from "react";
import * as Y from "yjs";
import { useTheme } from "next-themes";
import { withCollaboration } from "@blocknote/core/yjs";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { createFileUrlCache } from "@/lib/files";
import { useSession } from "@/lib/session";
import { keeperAppSchema } from "./schema";

export interface VersionPreviewProps {
  orgId: string;
  /** The version's whole Yjs document. */
  state: Uint8Array;
}

/**
 * One version of a page, read-only (KC-5): the same schema and look as the
 * editor, over a document of its own, so nothing reaches the page or its
 * room. Loaded with next/dynamic from the page screen only.
 */
export default function VersionPreview({ orgId, state }: VersionPreviewProps) {
  const { resolvedTheme } = useTheme();
  const { client } = useSession();
  const doc = React.useMemo(() => {
    const d = new Y.Doc();
    Y.applyUpdate(d, state);
    return d;
  }, [state]);
  const fileUrlCache = React.useMemo(
    () =>
      createFileUrlCache(async (oId, fileId) => {
        const res = await client.pages.getFile(oId, fileId);
        return { downloadUrl: res.downloadUrl, expiresAt: res.expiresAt };
      }),
    [client],
  );
  const resolveFileUrl = React.useCallback((url: string) => fileUrlCache.resolve(orgId, url), [fileUrlCache, orgId]);
  const created = useCreateBlockNote(
    withCollaboration({
      schema: keeperAppSchema,
      resolveFileUrl,
      collaboration: {
        fragment: doc.getXmlFragment(PAGE_DOC_FRAGMENT),
        user: { name: "", color: "#6b7280" },
      },
    }),
    [doc, resolveFileUrl],
  );
  return (
    <div className="keeper-editor -mx-[2px]" aria-label="Earlier version, read-only">
      <BlockNoteView
        editor={created as never}
        editable={false}
        theme={resolvedTheme === "dark" ? "dark" : "light"}
        slashMenu={false}
        sideMenu={false}
        formattingToolbar={false}
      />
    </div>
  );
}
