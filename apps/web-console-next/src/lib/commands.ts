/**
 * The things quick find (cmd-K) can do besides opening a page (KP-10: New
 * note; KG-5: New meeting). Shown above the page results when the field is empty or the
 * query matches a word of the command's label or one of its aliases.
 * Dependency-free.
 */

export type QuickCommandId = "new-note" | "new-meeting";

export interface QuickCommand {
  id: QuickCommandId;
  label: string;
  aliases: readonly string[];
}

export const QUICK_COMMANDS: readonly QuickCommand[] = [
  { id: "new-note", label: "New note", aliases: ["write", "capture", "jot"] },
  { id: "new-meeting", label: "New meeting", aliases: ["record", "transcribe"] },
];

/** The commands to show for `query`, in their order. */
export function matchCommands(query: string, commands: readonly QuickCommand[] = QUICK_COMMANDS): QuickCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...commands];
  return commands.filter((c) => {
    const words = [c.label.toLowerCase(), ...c.label.toLowerCase().split(/\s+/), ...c.aliases];
    return words.some((w) => w.startsWith(q)) || c.label.toLowerCase().includes(q);
  });
}
