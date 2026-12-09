import type {
  PageKind,
  PublicBlock,
  PublicFavorite,
  PublicPage,
  PublicPageCrumb,
  PublicRecent,
} from "@saas/contracts/pages";
import type { BlockRow, Favorite, Page, PageCrumb, Recent } from "@saas/db/pages";
import { orgPublicId, pagePublicId } from "./ids.js";

// Rows hold UUIDs; the wire carries `pg_<hex>` / `org_<hex>`.

export function toPublicPage(page: Page): PublicPage {
  return {
    id: pagePublicId(page.id),
    orgId: orgPublicId(page.orgId),
    parentId: page.parentId ? pagePublicId(page.parentId) : null,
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
  };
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

export function toPublicFavorite(favorite: Favorite): PublicFavorite {
  return {
    page: toPublicPage(favorite.page),
    position: favorite.position,
    createdAt: favorite.createdAt.toISOString(),
  };
}

export function toPublicRecent(recent: Recent): PublicRecent {
  return { page: toPublicPage(recent.page), visitedAt: recent.visitedAt.toISOString() };
}
