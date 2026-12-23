// KG-27: the action items in Enhance's notes that name the member become
// their to-dos. Notes list them under "## Action items" as "Owner — task",
// perhaps ending with the moment they were said ([00:41](#t=00:41), KG-26).
// An owner names the member when its first word is the member's first name:
// from the names the app sends with Enhance, else the start of their email
// ("ada" in ada.lindqvist@…). "Unassigned" names nobody.

export interface ActionItem {
  owner: string;
  task: string;
  /** The moment cited, in milliseconds, or null. */
  ms: number | null;
}

const SECTION_RE = /^##\s+action items\s*$/i;
const NEXT_SECTION_RE = /^#{1,2}\s+/;
const BULLET_RE = /^\s*[-*+]\s+(.*)$/;
const OWNER_SPLIT_RE = /\s+[—–-]\s+|:\s+/;
const STAMP_RE = /\s*\[(\d{1,3}):([0-5]\d)\](?:\(#t=\d{1,3}:[0-5]\d\))?\s*$/;
const TASK_MAX = 500;

/** The bullets of the Action items section, as owner, task and moment. */
export function actionItems(markdown: string): ActionItem[] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => SECTION_RE.test(line.trim()));
  if (start < 0) return [];
  const items: ActionItem[] = [];
  for (const line of lines.slice(start + 1)) {
    if (NEXT_SECTION_RE.test(line.trim())) break;
    const bullet = BULLET_RE.exec(line);
    if (!bullet) continue;
    let rest = bullet[1]!.replace(/^\[[ xX]\]\s+/, "").replace(/\*\*/g, "").trim();
    let ms: number | null = null;
    const stamp = STAMP_RE.exec(rest);
    if (stamp) {
      ms = (Number(stamp[1]) * 60 + Number(stamp[2])) * 1000;
      rest = rest.slice(0, stamp.index).trim();
    }
    const parts = rest.split(OWNER_SPLIT_RE);
    if (parts.length < 2) continue;
    const owner = parts[0]!.trim();
    const task = parts.slice(1).join(" — ").trim().replace(/[.;]$/, "");
    if (!owner || !task || /^none( recorded)?$/i.test(rest)) continue;
    items.push({ owner, task: task.slice(0, TASK_MAX), ms });
  }
  return items;
}

/** The first names a member answers to: from the names given, and the start of their email. */
export function memberFirstNames(names: readonly string[], email: string | null): string[] {
  const out = new Set<string>();
  for (const name of names) {
    const first = name.trim().split(/\s+/)[0]?.toLowerCase();
    if (first && first.length > 1) out.add(first);
  }
  const local = email?.split("@")[0]?.split(/[._+-]/)[0]?.toLowerCase();
  if (local && local.length > 1) out.add(local);
  return [...out];
}

/** Whether an owner is the member. `me`: they recorded the meeting, so the transcript's "Me" is them (KV-2). */
export function isMine(owner: string, firstNames: readonly string[], me: boolean): boolean {
  const first = owner.trim().split(/[\s,]+/)[0]?.toLowerCase() ?? "";
  return first !== "unassigned" && (firstNames.includes(first) || (me && owner.trim().toLowerCase() === "me"));
}

/** The items whose owner is the member. */
export function itemsFor(items: readonly ActionItem[], firstNames: readonly string[], me = false): ActionItem[] {
  return items.filter((item) => isMine(item.owner, firstNames, me));
}
