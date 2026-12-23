// KE-4: the day an action item says it is due, counted from the meeting's.
// Only a day the words name, in the shapes English notes use ("by Friday",
// "tomorrow", "by 14 January", "2027-01-14"); anything else has none. A wrong
// date is worse than no date.

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const BY = "(?:by|before|on|due|until)";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const plus = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);

/** A day and a month as the next such day on or after the meeting. Null for the 31st of February. */
function dated(from: Date, day: number, month: number, year?: number): string | null {
  for (const y of year ? [year] : [from.getUTCFullYear(), from.getUTCFullYear() + 1]) {
    const d = new Date(Date.UTC(y, month, day));
    if (d.getUTCMonth() !== month || d.getUTCDate() !== day) return null;
    if (year || d >= from) return iso(d);
  }
  return null;
}

/** `day` is the meeting's, `YYYY-MM-DD`. */
export function dueDay(task: string, day: string): string | null {
  const from = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(from.getTime())) return null;
  const text = task.toLowerCase();
  const stated = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (stated) return dated(from, Number(stated[3]), Number(stated[2]) - 1, Number(stated[1]));
  const dm = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}\\b(?:,? (\\d{4}))?`).exec(text);
  if (dm) return dated(from, Number(dm[1]), MONTHS.indexOf(dm[2]!.slice(0, 3)), dm[3] ? Number(dm[3]) : undefined);
  const md = new RegExp(`\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)?\\b(?:,? (\\d{4}))?`).exec(text);
  if (md) return dated(from, Number(md[2]), MONTHS.indexOf(md[1]!.slice(0, 3)), md[3] ? Number(md[3]) : undefined);
  if (/\btomorrow\b/.test(text)) return iso(plus(from, 1));
  if (new RegExp(`\\b(?:${BY} )?(?:today|tonight|end of (?:the )?day|eod)\\b`).test(text)) return iso(from);
  // "next Friday" is this week's to some and next week's to others: none.
  const named = new RegExp(`\\b${BY} (?:this )?(${DAYS.join("|")})\\b`).exec(text);
  if (named) return iso(plus(from, (DAYS.indexOf(named[1]!) - from.getUTCDay() + 7) % 7 || 7));
  if (new RegExp(`\\b${BY} (?:the )?end of (?:the |this )?week\\b`).test(text)) return iso(plus(from, (5 - from.getUTCDay() + 7) % 7));
  return null;
}
