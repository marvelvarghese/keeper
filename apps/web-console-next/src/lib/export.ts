/** KR-6: the Export dialog's choices, and saving what the server sent. */

export type ExportFormat = "markdown" | "html";

export function exportFormatLabel(format: ExportFormat): string {
  return format === "markdown" ? "Markdown" : "HTML";
}

/** Saves a file the way a link with `download` does. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
