// Card, bank and ID numbers, phone numbers and email addresses taken out of a
// transcript before it is stored (keeper-consent KW-5, design §5).
//
// A pure function between whoever wrote the speech down and the store. What it
// takes out is gone: nothing keeps it, so nothing can bring it back. Digits
// spoken in English ("double four two") are read as digits; other languages
// only when the transcriber wrote digits. It looks for shapes, so it misses
// some and takes a few it should not. Settings says so.
//
// Every way text reaches `kg_transcript_segments` must pass through here when
// `SpeechSettings.hideNumbers` says so.

export type HiddenLabel = "[card number]" | "[security code]" | "[bank account]" | "[ID number]" | "[phone number]" | "[email address]" | "[number]";

interface Span {
  start: number;
  end: number;
  label: HiddenLabel;
}

/** Digits as they stand in the text: a group, or a word or two that says some. */
interface Digits {
  start: number;
  end: number;
  digits: string;
}

// ── Digits, written and spoken ───────────────────────────────

const UNITS: Record<string, string> = { zero: "0", oh: "0", o: "0", nought: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9" };
const TEENS: Record<string, string> = { ten: "10", eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17", eighteen: "18", nineteen: "19" };
const TENS: Record<string, string> = { twenty: "2", thirty: "3", forty: "4", fifty: "5", sixty: "6", seventy: "7", eighty: "8", ninety: "9" };
const any = (words: Record<string, string>) => Object.keys(words).join("|");
/** The zeros of the scripts a transcriber may write digits in. */
const ZEROS = [0x30, 0x660, 0x6f0, 0x966, 0xff10];
const DIGIT = "0-9\\u0660-\\u0669\\u06f0-\\u06f9\\u0966-\\u096f\\uff10-\\uff19";
const TOKEN = new RegExp(
  [
    // An amount, 1,250,000.50, is no part of a number read out.
    String.raw`(?<![\d,.])(?<amount>\d{1,3}(?:,\d{3})+(?:\.\d+)?)(?!,?\d)`,
    `(?<group>[${DIGIT}]+)`,
    String.raw`\b(?:(?<times>double|triple)[\s-]+(?<unit>${any(UNITS)}|\d)|(?<tens>${any(TENS)})(?:[\s-]+(?<rest>${any(UNITS)}))?|(?<hundreds>${any(UNITS)})[\s-]+hundred|(?<teen>${any(TEENS)})|(?<one>${any(UNITS)}))\b`,
  ].join("|"),
  "giu",
);

function plain(group: string): string {
  return [...group].map((char) => String(char.charCodeAt(0) - Math.max(...ZEROS.filter((zero) => zero <= char.charCodeAt(0))))).join("");
}

/** What may stand between two parts of one number. */
const BETWEEN = /^[\s.,()\-\u2010-\u2015·]*(?:(?:uh|um|erm|er|dash|hyphen|space|then)\b[\s.,-]*){0,2}$/i;
const BETWEEN_MAX = 24;

/** Every number read out, as its parts, in order. */
function readRuns(text: string): Digits[][] {
  const runs: Digits[][] = [];
  let run: Digits[] = [];
  for (const match of text.matchAll(TOKEN)) {
    const g = match.groups!;
    const start = match.index;
    const unit = (word: string) => UNITS[word.toLowerCase()] ?? word;
    let digits: string | null;
    if (g.amount) digits = null;
    else if (g.group) digits = plain(g.group);
    else if (g.times) digits = unit(g.unit!).repeat(g.times.toLowerCase() === "double" ? 2 : 3);
    else if (g.tens) digits = TENS[g.tens.toLowerCase()]! + (g.rest ? unit(g.rest) : "0");
    else if (g.hundreds) digits = `${unit(g.hundreds)}00`;
    else digits = g.teen ? TEENS[g.teen.toLowerCase()]! : unit(g.one!);
    const last = run.at(-1);
    const joins = last && start - last.end <= BETWEEN_MAX && BETWEEN.test(text.slice(last.end, start));
    if (run.length > 0 && (digits === null || !joins)) {
      runs.push(run);
      run = [];
    }
    if (digits !== null) run.push({ start, end: start + match[0].length, digits });
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

const digitsOf = (parts: readonly Digits[]) => parts.map((part) => part.digits).join("");

// ── What a number is ─────────────────────────────────────────

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) digit = digit > 4 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

function isCard(digits: string): boolean {
  const { length } = digits;
  const issued =
    (/^4/.test(digits) && (length === 13 || length === 16 || length === 19)) ||
    (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(digits) && length === 16) ||
    (/^3[47]/.test(digits) && length === 15) ||
    (/^3(0[0-5]|[689])/.test(digits) && length === 14) ||
    (/^(6|35|5[06-9]|8[12])/.test(digits) && length >= 16 && length <= 19);
  return issued && luhn(digits);
}

const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29,
  ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20,
  LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25,
  QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

function ibanChecks(iban: string): boolean {
  let rest = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    const value = char >= "A" ? char.charCodeAt(0) - 55 : Number(char);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return rest === 1;
}

/** Letters are said one by one, or written in capitals: an IBAN's are never small. */
const IBAN_START = /(?<![A-Za-z0-9])[A-Z][\s.-]{0,2}[A-Z](?![a-z])/g;
const IBAN_MAX_TEXT = 260;

function findIbans(text: string, runs: readonly Digits[][]): Span[] {
  const at = new Map(runs.flat().map((part) => [part.start, part]));
  const spans: Span[] = [];
  for (const match of text.matchAll(IBAN_START)) {
    const start = match.index;
    const wanted = IBAN_LENGTHS[match[0].replace(/[^A-Z]/g, "")];
    if (!wanted) continue;
    let iban = "";
    let pos = start;
    let end = start;
    while (iban.length < wanted && pos < text.length && pos - start < IBAN_MAX_TEXT) {
      const part = at.get(pos);
      if (part) {
        iban += part.digits;
        end = pos = part.end;
      } else if (/[A-Z]/.test(text[pos]!)) {
        iban += text[pos]!;
        end = pos += 1;
      } else if (/[\s.,\-]/.test(text[pos]!)) pos += 1;
      else break;
    }
    if (iban.length === wanted && /^..\d\d/.test(iban) && ibanChecks(iban)) spans.push({ start, end, label: "[bank account]" });
  }
  return spans;
}

const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,5}/gu;
/** "jo dot smith at acme dot com". */
const SPOKEN_EMAIL = /\b[\w+-]{1,64}(?:(?:\s+dot\s+|\.)[\w+-]{1,64}){0,3}\s+at\s+[\w-]{1,63}(?:(?:\s+dot\s+|\.)[a-z]{2,24}){1,3}\b/gi;
const SAID_DOT = /\sdot\s/i;

/** What is said just before a number, that tells what it is. */
const BEFORE = 48;
const SAYS_CARD = /\b(?:card|visa|mastercard|amex|american express)\b/i;
const SAYS_CODE = /\b(?:cvv|cvc|cvv2|c v v|c v c|security code|verification code|pin(?: code| number)?)\b[^.?!\n]{0,24}$/i;
const SAYS_ID = /\b(?:social security|ssn|s s n|passport|driver'?s licen[cs]e|tax id|national insurance|identity number|id number)\b/i;
const SAYS_ACCOUNT = /\b(?:account (?:number|no)|bank account|routing|sort code|iban)\b/i;
const SAYS_PHONE = /\b(?:phone|telephone|mobile|cell|whatsapp|fax|call me|text me|reach me|ring me|my number)\b/i;
const MONEY_BEFORE = /[$€£¥₹]\s*$/;
const MONEY_AFTER = /^\s*(?:[$€£¥₹%]|(?:dollars|euros|pounds|percent|rupees|thousand|million|billion)\b)/i;

/** The first `count` digits from part `from`, when they end where a part ends. */
function take(run: readonly Digits[], from: number, count: number): number | null {
  let length = 0;
  for (let i = from; i < run.length && length < count; i += 1) {
    length += run[i]!.digits.length;
    if (length === count) return i + 1;
  }
  return null;
}

/** A North American number, said in its three parts, in ones and twos, or at once. */
function isNorthAmerican(parts: readonly Digits[]): boolean {
  if (!/^[2-9]\d\d[2-9]\d{6}$/.test(digitsOf(parts))) return false;
  if (parts.length === 1 || parts.every((part) => part.digits.length <= 2)) return true;
  const ends = new Set<number>();
  let length = 0;
  for (const part of parts) ends.add((length += part.digits.length));
  return ends.has(3) && ends.has(6);
}

/** `floor`: where the number before it ends. What was said of that one says nothing of this. */
function findInRun(text: string, run: readonly Digits[], floor: number): Span[] {
  const spans: Span[] = [];
  const span = (from: number, to: number, label: HiddenLabel) => {
    let { start } = run[from]!;
    const { end } = run[to - 1]!;
    // The bracket of (415) goes with it.
    if (text[start - 1] === "(" && text.slice(start, end).includes(")")) start -= 1;
    spans.push({ start, end, label });
  };
  const all = digitsOf(run);
  const before = text.slice(Math.max(floor, run[0]!.start - BEFORE), run[0]!.start);
  const after = text.slice(run.at(-1)!.end, run.at(-1)!.end + 12);

  // What follows a card in the same breath is its date and its code: all goes.
  if (all.length >= 13) {
    for (let from = 0; from < run.length; from += 1) {
      for (const count of [19, 18, 17, 16, 15, 14, 13]) {
        const to = take(run, from, count);
        if (to !== null && isCard(digitsOf(run.slice(from, to)))) {
          span(from, run.length, "[card number]");
          // What came before it is looked at by itself.
          return from > 0 ? [...findInRun(text, run.slice(0, from), floor), ...spans] : spans;
        }
      }
    }
  }
  // Misheard by a digit, it fails its check: the word before it is enough.
  if (all.length >= 12 && SAYS_CARD.test(before)) return span(0, run.length, "[card number]"), spans;
  if (all.length >= 3 && all.length <= 6 && SAYS_CODE.test(before)) return span(0, run.length, "[security code]"), spans;
  if (all.length >= 6 && SAYS_ID.test(before)) return span(0, run.length, "[ID number]"), spans;
  if (all.length >= 6 && SAYS_ACCOUNT.test(before)) return span(0, run.length, "[bank account]"), spans;

  // A US social security number, in its three parts.
  for (let i = 0; i + 3 <= run.length; i += 1) {
    const [area, group, serial] = [run[i]!.digits, run[i + 1]!.digits, run[i + 2]!.digits];
    if (/^(?!000|666|9)\d{3}$/.test(area) && /^(?!00)\d\d$/.test(group) && /^(?!0000)\d{4}$/.test(serial)) return span(i, i + 3, "[ID number]"), spans;
  }

  if (MONEY_BEFORE.test(before) || MONEY_AFTER.test(after)) return spans;
  const plus = /(?:\+|\bplus)\s*\(?$/i.exec(before);
  if (plus && all.length >= 8 && all.length <= 17) {
    spans.push({ start: run[0]!.start - plus[0].length, end: run.at(-1)!.end, label: "[phone number]" });
    return spans;
  }
  for (let from = 0; from < run.length; from += 1) {
    const to = take(run, from, 10);
    if (to === null || !isNorthAmerican(run.slice(from, to))) continue;
    const country = from > 0 && run[from - 1]!.digits === "1" ? from - 1 : from;
    span(country, to, "[phone number]");
    from = to - 1;
  }
  if (spans.length > 0) return spans;
  // Elsewhere: from its leading 0, or because it was said to be one.
  if ((/^0[1-9]/.test(all) && all.length >= 9 && all.length <= 12) || (all.length >= 7 && all.length <= 15 && SAYS_PHONE.test(before))) span(0, run.length, "[phone number]");
  return spans;
}

// ── The transcript ───────────────────────────────────────────

/** Punctuation and space: nothing was said between here and the edge. */
const NOTHING = /^[\s\p{P}]*$/u;
/** From this many digits, a piece of a number cut at the edge of the audio goes too. */
const PIECE_MIN = 5;

/** The parts of a run that none of the spans from `next` on holds. */
function apart(run: readonly Digits[], taken: readonly Span[], next: number): Digits[] {
  let i = next;
  return run.filter((part) => {
    while (i < taken.length && taken[i]!.end <= part.start) i += 1;
    return !(taken[i] && taken[i]!.start < part.end);
  });
}

export interface HideOptions {
  /** The text begins or ends in the middle of the talk: what it holds of a number may be a piece. */
  cutAtStart?: boolean;
  cutAtEnd?: boolean;
}

/**
 * The same texts, in the order they were said, without the numbers. One that
 * runs over several is found; its label stands in the first, and a text left
 * with nothing is empty.
 */
export function hideNumbers(texts: readonly string[], options: HideOptions = {}): string[] {
  const text = texts.join("\n");
  const runs = readRuns(text);
  // Addresses and IBANs hold digits of their own: they come first.
  const written: Span[] = findIbans(text, runs);
  for (const m of text.matchAll(EMAIL)) written.push({ start: m.index, end: m.index + m[0].length, label: "[email address]" });
  for (const m of text.matchAll(SPOKEN_EMAIL)) if (SAID_DOT.test(m[0])) written.push({ start: m.index, end: m.index + m[0].length, label: "[email address]" });
  written.sort((a, b) => a.start - b.start);
  const taken: Span[] = [];
  for (const span of written) if (taken.length === 0 || span.start >= taken.at(-1)!.end) taken.push(span);
  const found = [...taken];
  let next = 0;
  let floor = 0;
  for (const run of runs) {
    while (next < taken.length && taken[next]!.end <= run[0]!.start) next += 1;
    const free = taken[next] && taken[next]!.start < run.at(-1)!.end ? apart(run, taken, next) : run;
    if (free.length === 0) continue;
    const before = taken[next - 1]?.end ?? 0;
    const spans = findInRun(text, free, Math.max(floor, before <= free[0]!.start ? before : 0));
    if (spans.length > 0) floor = spans.at(-1)!.end;
    const piece =
      spans.length === 0 &&
      digitsOf(free).length >= PIECE_MIN &&
      ((options.cutAtStart && NOTHING.test(text.slice(0, free[0]!.start))) || (options.cutAtEnd && NOTHING.test(text.slice(free.at(-1)!.end))));
    found.push(...(piece ? [{ start: free[0]!.start, end: free.at(-1)!.end, label: "[number]" } as const] : spans));
  }
  if (found.length === 0) return [...texts];
  found.sort((a, b) => a.start - b.start);

  const out: string[] = [];
  let offset = 0;
  let first = 0;
  for (const part of texts) {
    const end = offset + part.length;
    let kept = "";
    let from = offset;
    while (first < found.length && found[first]!.end <= offset) first += 1;
    for (let i = first; i < found.length && found[i]!.start < end; i += 1) {
      const span = found[i]!;
      kept += text.slice(from, Math.max(from, span.start)) + (span.start >= offset ? span.label : "");
      from = Math.min(end, span.end);
    }
    kept += text.slice(from, end);
    out.push(kept === part ? part : NOTHING.test(kept) ? "" : kept.replace(/ {2,}/g, " ").trim());
    offset = end + 1;
  }
  return out;
}

/** The digits, or the letters an IBAN begins with, that a text ends in: what comes next may go on with them. */
const LETTERS_AT_END = /(?<![A-Za-z])[A-Z](?:[\s.-]?[A-Z]){1,3}[\s.,-]*$/;

export function endsInNumber(text: string): boolean {
  const last = readRuns(text).at(-1)?.at(-1);
  return (last !== undefined && NOTHING.test(text.slice(last.end))) || LETTERS_AT_END.test(text);
}

/**
 * Text still being written down, as it may be shown: without the numbers in
 * it, and without the one it ends in, which may not be complete. `goesOn`: it
 * follows on from text that ended in one.
 */
export function hideInterim(text: string, goesOn: boolean): string {
  let shown = hideNumbers([text])[0]!;
  const runs = readRuns(shown);
  const last = runs.at(-1);
  if (last && NOTHING.test(shown.slice(last.at(-1)!.end))) shown = shown.slice(0, last[0]!.start).trimEnd();
  const head = runs[0];
  if (goesOn && head && head.at(-1)!.end <= shown.length && NOTHING.test(shown.slice(0, head[0]!.start))) shown = shown.slice(head.at(-1)!.end).trimStart();
  return shown;
}
