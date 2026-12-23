/**
 * Voice typing into other apps (keeper-capture KY-5): what the page asks of
 * the desktop app (apps/desktop/src-tauri/src/dictate_elsewhere.rs), and what
 * was said as Markdown for a page that keeps it. DOM-free, so it is tested.
 */

import type { NativeBridge } from "./meetings/native-capture";

export interface ElsewhereStatus {
  /** This system can. */
  offered: boolean;
  on: boolean;
  /** The system lets the app press keys. */
  permitted: boolean;
  /** Another app has the shortcut. */
  taken: boolean;
}

/** Null without a desktop app that knows it. */
export async function dictationElsewhere(bridge: Pick<NativeBridge, "invoke"> | null, ask: { on?: boolean; language?: string | null; terms?: readonly string[] } = {}): Promise<ElsewhereStatus | null> {
  if (!bridge) return null;
  try {
    const status = await bridge.invoke<ElsewhereStatus>("dictation_elsewhere", { on: ask.on ?? null, language: ask.language ?? null, terms: ask.terms ?? null });
    return status.offered ? status : null;
  } catch {
    return null;
  }
}

/** What was said, as one paragraph of just those words: none of its marks is Markdown. */
export function saidAsMarkdown(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[!-/:-@[-`{-~]/g, "\\$&");
}
