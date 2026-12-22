// KV-5: the page's images, for the notes model. A photo of a whiteboard says
// what the transcript only points at.
//
// Each image a member put on the page is named in the notes where it stands
// (`![Image 1](image:1)`) and sent beside them under that name. Its bytes are
// read through pages-worker as the member, so a file they may not open is not
// read. One that cannot be sent (another format, too large, gone) is left out;
// notes are never held up by a picture.

import { FILE_URL_PREFIX } from "@saas/contracts/pages";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import type { ActorContext } from "../authz.js";
import type { NotesImage } from "../llm/model.js";
import { getFileBytes } from "../pages-client.js";

/** The most images one run sends. */
export const NOTES_IMAGES_MAX = 10;
/** The provider takes 5 MB an image as base64. The app scales photos down to fit at upload. */
export const NOTES_IMAGE_MAX_BYTES = 3_750_000;
/** All of them together: they are held in memory, and once more as base64. */
export const NOTES_IMAGES_TOTAL_BYTES = 15_000_000;

const TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

export interface PageImage {
  number: number;
  fileId: string;
}

/** The blocks with each uploaded image named by its number, and the images; the first ten, in the page's order. */
export function numberImages(blocks: readonly MarkdownBlock[]): { blocks: MarkdownBlock[]; images: PageImage[] } {
  const images: PageImage[] = [];
  const walk = (block: MarkdownBlock): MarkdownBlock => {
    const children = Array.isArray(block.children) && block.children.length > 0 ? { children: block.children.map(walk) } : {};
    const url = block.type === "image" ? (block.props as { url?: unknown } | undefined)?.url : undefined;
    if (typeof url !== "string" || !url.startsWith(FILE_URL_PREFIX) || images.length >= NOTES_IMAGES_MAX) return { ...block, ...children };
    const number = images.length + 1;
    images.push({ number, fileId: url.slice(FILE_URL_PREFIX.length) });
    return { ...block, ...children, props: { ...(block.props as object), url: `image:${number}`, name: `Image ${number}` } } as MarkdownBlock;
  };
  return { blocks: blocks.map(walk), images };
}

/** The type the bytes are, whatever the file was called: a wrong one fails the whole request. */
export function sniffImage(bytes: Uint8Array): string | null {
  const at = (offset: number, text: string): boolean => [...text].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && at(1, "PNG")) return "image/png";
  if (at(0, "GIF8")) return "image/gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  return null;
}

/** The images that can be sent, in order. */
export async function readImages(
  pages: Fetcher,
  orgPublicId: string,
  images: readonly PageImage[],
  actor: ActorContext,
  requestId: string,
): Promise<NotesImage[]> {
  const read: NotesImage[] = [];
  let total = 0;
  for (const image of images) {
    const file = await getFileBytes(pages, orgPublicId, image.fileId, actor, requestId, {
      types: TYPES,
      maxBytes: Math.min(NOTES_IMAGE_MAX_BYTES, NOTES_IMAGES_TOTAL_BYTES - total),
    });
    const type = file && sniffImage(file);
    if (!file || !type) continue;
    total += file.byteLength;
    read.push({ label: `Image ${image.number}`, mediaType: type as NotesImage["mediaType"], bytes: file });
  }
  return read;
}
