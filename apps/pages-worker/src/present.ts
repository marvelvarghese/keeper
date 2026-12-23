import {
  FILE_URL_PREFIX,
  type PageKind,
  type PublicAgentConnection,
  type PublicBlock,
  type PublicFavorite,
  type PublicFile,
  type PublicLibraryPage,
  type PublicPage,
  type PublicPageCrumb,
  type PublicRecent,
} from "@saas/contracts/pages";
import type {
  AgentConnection,
  BlockRow,
  Favorite,
  LibraryPage,
  Page,
  PageCrumb,
  PageFile,
  Recent,
} from "@saas/db/pages";
import { agentConnectionPublicId, filePublicId, orgPublicId, pagePublicId, teamspacePublicId } from "./ids.js";

// Rows hold UUIDs; the wire carries `pg_<hex>` / `org_<hex>`.

export function toPublicPage(page: Page, confinedRootId?: string | null): PublicPage {
  const hideParent = Boolean(confinedRootId && page.id === confinedRootId);
  return {
    id: pagePublicId(page.id),
    orgId: orgPublicId(page.orgId),
    parentId: hideParent ? null : page.parentId ? pagePublicId(page.parentId) : null,
    kind: page.kind as PageKind,
    databaseId: page.databaseId ? pagePublicId(page.databaseId) : null,
    title: page.title,
    icon: page.icon,
    cover: page.cover,
    position: page.position,
    createdBy: page.createdBy,
    updatedBy: page.updatedBy,
    createdAt: page.createdAt.toISOString(),
    updatedAt: page.updatedAt.toISOString(),
    trashedAt: page.trashedAt ? page.trashedAt.toISOString() : null,
    trashedRoot: page.trashedRoot ? pagePublicId(page.trashedRoot) : null,
    hasChildren: page.hasChildren,
    teamspaceId: page.teamspaceId ? teamspacePublicId(page.teamspaceId) : null,
    ...(page.holdsMeeting ? { meeting: true as const } : {}),
  };
}

export function toPublicLibraryPage(page: LibraryPage, confinedRootId?: string | null): PublicLibraryPage {
  return { ...toPublicPage(page, confinedRootId), root: { id: pagePublicId(page.rootId), title: page.rootTitle } };
}

export function toPublicCrumb(crumb: PageCrumb): PublicPageCrumb {
  return { id: pagePublicId(crumb.id), title: crumb.title, icon: crumb.icon };
}

export function toPublicBlock(block: BlockRow): PublicBlock {
  return {
    id: block.id,
    parentId: block.parentId,
    position: block.position,
    depth: block.depth,
    type: block.type,
    props: block.props,
    text: block.text,
  };
}

export function toPublicFavorite(favorite: Favorite, confinedRootId?: string | null): PublicFavorite {
  return {
    page: toPublicPage(favorite.page, confinedRootId),
    position: favorite.position,
    createdAt: favorite.createdAt.toISOString(),
  };
}

export function toPublicRecent(recent: Recent, confinedRootId?: string | null): PublicRecent {
  return {
    page: toPublicPage(recent.page, confinedRootId),
    visitedAt: recent.visitedAt.toISOString(),
  };
}

export function toPublicFile(file: PageFile): PublicFile {
  const id = filePublicId(file.id);
  return {
    id,
    orgId: orgPublicId(file.orgId),
    pageId: pagePublicId(file.pageId),
    name: file.name,
    mime: file.mime,
    size: file.size,
    kind: file.kind,
    url: `${FILE_URL_PREFIX}${id}`,
    createdBy: file.createdBy,
    createdAt: file.createdAt.toISOString(),
  };
}

export function toPublicAgentConnection(conn: AgentConnection): PublicAgentConnection {
  return {
    id: agentConnectionPublicId(conn.id),
    orgId: orgPublicId(conn.orgId),
    userId: conn.userId,
    name: conn.name,
    access: conn.access,
    rootPageId: conn.rootPageId ? pagePublicId(conn.rootPageId) : null,
    via: conn.via,
    tokenPrefix: conn.tokenPrefix,
    oauthClientId: conn.oauthClientId,
    lastUsedAt: conn.lastUsedAt ? conn.lastUsedAt.toISOString() : null,
    revokedAt: conn.revokedAt ? conn.revokedAt.toISOString() : null,
    createdAt: conn.createdAt.toISOString(),
  };
}
