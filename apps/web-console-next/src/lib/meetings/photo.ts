/**
 * Photos on a meeting's page are read by the notes model (KV-5), which takes
 * images up to 5 MB as base64. A phone's photo is often larger, so on such a
 * page a large one is scaled down before it is uploaded; everything else, and
 * every other page, is uploaded as it is.
 */

/** The model's limit as bytes, before base64. */
export const PHOTO_MAX_BYTES = 3_500_000;
/** The longest side kept: more than the model looks at, and enough to read a whiteboard. */
export const PHOTO_MAX_SIDE = 2576;

const SCALABLE: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp"]);

export function needsScaling(file: { type: string; size: number }): boolean {
  return SCALABLE.has(file.type) && file.size > PHOTO_MAX_BYTES;
}

/** The size to draw it at: its own, or with the longest side at PHOTO_MAX_SIDE. */
export function scaledSize(width: number, height: number): { width: number; height: number } {
  const by = Math.min(1, PHOTO_MAX_SIDE / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * by)), height: Math.max(1, Math.round(height * by)) };
}

/** The photo, small enough for the model; the file itself when it already is, or cannot be drawn. */
export async function scalePhoto(file: File): Promise<File> {
  if (!needsScaling(file) || typeof createImageBitmap !== "function") return file;
  try {
    // The photo's own rotation is drawn in, since the copy does not carry it.
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const { width, height } = scaledSize(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    // JPEG has no transparency: what was clear becomes white, not black.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob || blob.size === 0 || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file;
  }
}
