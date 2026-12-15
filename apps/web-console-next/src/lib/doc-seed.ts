export interface SeededDoc {
  state: Uint8Array;
  seq: number;
  /** The highest editor schema version that wrote the document (KB-1); absent from an older server. */
  schemaVersion?: number;
}

export interface DocSeedClient {
  getDoc: (orgId: string, pageId: string) => Promise<SeededDoc>;
  seed: (orgId: string, pageId: string) => Promise<{ seq: number }>;
}

/**
 * Loads a page's Yjs document and guarantees it has been seeded on the server
 * (`seq > 0`) before an editor ever mounts on it.
 *
 * If the document is at `seq === 0`, calls `POST /pages/:id/seed` and reloads
 * the document. Throws if seeding fails or leaves the document unseeded so the
 * caller renders a Retry state instead of mounting an editor on an empty doc.
 */
export async function loadSeededDoc(
  pages: DocSeedClient,
  orgId: string,
  pageId: string,
): Promise<SeededDoc> {
  const first = await pages.getDoc(orgId, pageId);
  if (first.seq > 0) return first;

  const seeded = await pages.seed(orgId, pageId);
  if (seeded.seq <= 0) {
    throw new Error("Document remained unseeded after seed request");
  }

  const next = await pages.getDoc(orgId, pageId);
  if (next.seq <= 0) {
    throw new Error("Document remained unseeded after reload");
  }
  return next;
}
