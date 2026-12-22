"use client";

import * as React from "react";

/**
 * The page an editor is showing, for blocks that act on it (KB-6: a button's
 * set_values works on a database row's page, against its database).
 */
export interface EditorPage {
  pageId: string;
  /** `page`, `database` or `row`; "" while unknown. */
  kind: string;
  /** For a row, its database (`pg_…`); else null. */
  databaseId: string | null;
  /** The signed-in person: who a button's @me is. */
  userId: string | null;
}

export const EditorPageContext = React.createContext<EditorPage>({ pageId: "", kind: "", databaseId: null, userId: null });

export function useEditorPage(): EditorPage {
  return React.useContext(EditorPageContext);
}
