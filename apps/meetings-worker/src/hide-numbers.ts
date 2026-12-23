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

/** Shown for a number that is not finished: the rest is still to be heard. */
export const UNFINISHED = "…";

interface Span {
  start: number;
  end: number;
  /** Empty: the rest of a number whose label stands before it. */
  label: HiddenLabel | typeof UNFINISHED | "";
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
    // An amount, 1,250,000.50 or 0.25, is no part of a number read out.
    String.raw`(?<![\d,.])(?<amount>\d{1,3}(?:,\d{3})+(?:\.\d+)?|0\.\d+)(?![,.]?\d)`,
    `(?<group>[${DIGIT}]+)`,
    String.raw`\b(?:(?<times>double|triple)[\s.,-]+(?<unit>${any(UNITS)}|\d)|(?<tens>${any(TENS)})(?:[\s-]+(?<rest>${any(UNITS)}))?|(?<hundreds>${any(UNITS)})[\s-]+hundred|(?<teen>${any(TEENS)})|(?!one\s+(?:moment|sec|second|minute)\b)(?<one>${any(UNITS)}))\b`,
  ].join("|"),
  "giu",
);

function plain(group: string): string {
  return [...group].map((char) => String(char.charCodeAt(0) - Math.max(...ZEROS.filter((zero) => zero <= char.charCodeAt(0))))).join("");
}

/** What may stand between two parts of one number, said by who reads it out. */
const FILLER = "uh|um|erm|er|dash|hyphen|space|then";
const BETWEEN = new RegExp(String.raw`^[\s.,()\-\u2010-\u2015·]*(?:(?:${FILLER})\b[\s.,-]*){0,2}$`, "i");
/** …or by who writes it down: "Okay.", "mm-hmm". Joined so, only a card and a phone number are looked for. */
const HEARD = "and|ok|okay|yes|yeah|yep|yup|right|sure|mm|hmm|mhm|hm|got it|go on|uh huh|alright|all right|perfect|great|lovely|cool|one moment|one sec|one second|one minute|hold on|hang on";
const BETWEEN_LOOSE = new RegExp(String.raw`^[\s.,!?()\-\u2010-\u2015·]*(?:(?:${FILLER}|${HEARD})\b[\s.,!?-]*){0,4}$`, "i");
const BETWEEN_MAX = 40;
const LIST = /\band\b.*\band\b/is;

/** Every number read out, as its parts, in order. */
function readRuns(text: string, between = BETWEEN): Digits[][] {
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
    const joins = last && start - last.end <= BETWEEN_MAX && between.test(text.slice(last.end, start));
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

/** Letters said one by one, or in capitals; small ones only right before its digits. Its length and its checksum decide. */
const IBAN_START = /(?<![A-Za-z0-9])(?:[A-Z][\s.-]{0,2}[A-Z](?![a-z])|[A-Za-z]{2}(?=\s?\d\d))/g;
const IBAN_MAX_TEXT = 260;

function findIbans(text: string, runs: readonly Digits[][]): Span[] {
  const at = new Map(runs.flat().map((part) => [part.start, part]));
  const spans: Span[] = [];
  for (const match of text.matchAll(IBAN_START)) {
    const start = match.index;
    const wanted = IBAN_LENGTHS[match[0].replace(/[^A-Za-z]/g, "").toUpperCase()];
    if (!wanted) continue;
    let iban = "";
    let pos = start;
    let end = start;
    while (iban.length < wanted && pos < text.length && pos - start < IBAN_MAX_TEXT) {
      const part = at.get(pos);
      if (part) {
        iban += part.digits;
        end = pos = part.end;
      } else if (/[A-Za-z]/.test(text[pos]!)) {
        iban += text[pos]!.toUpperCase();
        end = pos += 1;
      } else if (/[\s.,\-]/.test(text[pos]!)) pos += 1;
      else break;
    }
    if (iban.length === wanted && /^..\d\d/.test(iban) && ibanChecks(iban)) spans.push({ start, end, label: "[bank account]" });
  }
  return spans;
}

/** An IBAN the text ends in the middle of, letters and all: FR14 2004 1010 0505 0001 3M. */
function halfIban(text: string, runs: readonly Digits[][]): Span | null {
  const from = Math.max(0, text.length - IBAN_MAX_TEXT);
  const digits: Digits[] = [];
  for (let n = runs.length - 1; n >= 0 && runs[n]!.at(-1)!.end > from; n -= 1) digits.unshift(...runs[n]!.filter((part) => part.start >= from));
  const at = new Map(digits.map((part) => [part.start, part]));
  for (const match of text.slice(from).matchAll(IBAN_START)) {
    const start = from + match.index;
    const wanted = IBAN_LENGTHS[match[0].replace(/[^A-Za-z]/g, "").toUpperCase()];
    // "it is 4242": Iceland's only in capitals.
    if (!wanted || /[a-z]/.test(match[0])) continue;
    let iban = "";
    let pos = start;
    while (pos < text.length && iban.length < wanted) {
      const part = at.get(pos);
      if (part) {
        iban += part.digits;
        pos = part.end;
      } else if (iban.length < 2 ? /[A-Za-z]/.test(text[pos]!) : /[A-Z]/.test(text[pos]!)) iban += text[pos++]!.toUpperCase();
      else if (/[\s.,\-]/.test(text[pos]!)) pos += 1;
      else break;
    }
    if (pos === text.length && iban.length >= 8 && iban.length < wanted && /^..\d\d/.test(iban) && !isDate(digits.filter((part) => part.start >= start))) return { start, end: text.length, label: "[number]" };
  }
  return null;
}

const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,5}/gu;
/** "jo dot smith at acme dot com". */
const SPOKEN_EMAIL = /\b[\w+-]{1,64}(?:(?:\s+dot\s+|\.)[\w+-]{1,64}){0,3}\s+at\s+[\w-]{1,63}(?:(?:\s+dot\s+|\.)[a-z]{2,24}){1,3}\b/gi;
const SAID_DOT = /\sdot\s/i;
/** "jo.smith at acme.com": what stands before "at" is a name, not one of these. */
const NOT_A_NAME = /^(?:am|are|arrive[sd]?|available|be|been|buy|check|data|docs?|find|found|here|him|her|host(?:ed|s)?|is|it|live[sd]?|look(?:ed|ing|s)?|me|meet(?:ing|s)?|out|page|people|register|shop|sign(?:ed)?|site|start(?:s|ed)?|that|them|there|this|up|us|visit|was|were|work(?:ed|ing|s)?|you)$/i;

/** "sales at stripe.com" is where someone works, unless this was said before it; "jo.smith at" is no word. */
const SAYS_EMAIL = /\b(?:(?:e-?mail|address)(?:\s+is)?|write to|(?:send|mail|forward)(?:\s+\w+)?\s+to|contact|reach)[\s:,]*$/i;
const LIKE_A_NAME = /[\d._+]/;

/** What is said just before a number, that tells what it is; and only such words between the two. */
const BEFORE = 64;
const LEADS = String.raw`(?:[\s:,.'"#(-]|\b(?:number|numbers|no|num|code|is|it|its|s|are|was|at|on|my|our|again|still|would|be|that|for|uh|um|so|then|okay|ok|yes|yeah|right|sure|mhm|hmm)\b)*$`;
const says = (words: string) => new RegExp(String.raw`\b(?:${words})\b${LEADS}`, "i");
const SAYS_CARD = says("card|visa|mastercard|amex|american express");
const SAYS_CODE = says("cvv|cvc|cvv2|c v v|c v c|security code|verification code|pin");
const SAYS_ID = says("social security|my social|social|ssn|s s n|passport|driver'?s licen[cs]e|tax id|national insurance|identity number|id number");
const SAYS_ACCOUNT = says("account|bank account|routing|sort code|iban");
/** An ID or an account may begin with one or two capitals: X1234567. */
const LETTERS_BEFORE = /(?<![A-Za-z])[A-Z]{1,2}[\s-]?$/;
const SAYS_PHONE = says("phone|telephone|mobile|cell|whatsapp|fax|call me|text me|reach me|ring me|my number");
const MONEY_BEFORE = /[$€£¥₹]\s*$/;
const MONEY_AFTER = /^\s*(?:[$€£¥₹%]|(?:dollars|euros|pounds|percent|rupees|thousand|million|billion)\b)/i;

const isYear = (digits: string): boolean => /^(?:19|20)\d\d$/.test(digits);
/** A date, 2026-12-23 or 12 5 2026, or years one after another. */
function isDate(parts: readonly Digits[]): boolean {
  if (parts.every((part) => isYear(part.digits))) return true;
  if (parts.length !== 3) return false;
  const small = (part: Digits) => part.digits.length <= 2 && Number(part.digits) >= 1 && Number(part.digits) <= 31;
  const [a, b, c] = parts as [Digits, Digits, Digits];
  return (isYear(a.digits) && small(b) && small(c)) || (small(a) && small(b) && isYear(c.digits));
}

/** The first `count` digits from part `from`, when they end where a part ends. */
function take(run: readonly Digits[], from: number, count: number): number | null {
  let length = 0;
  for (let i = from; i < run.length && length < count; i += 1) {
    length += run[i]!.digits.length;
    if (length === count) return i + 1;
  }
  return null;
}

/** A card's date and its code, said right after it. */
const AFTER_CARD_MAX = 8;

/** Where the card that begins with this part ends, if one does; the longest. */
function cardAt(run: readonly Digits[], from: number): number | null {
  if (!/^[2-689]/.test(run[from]!.digits)) return null;
  let digits = "";
  let found: number | null = null;
  for (let to = from; to < run.length && digits.length < 19; to += 1) {
    digits += run[to]!.digits;
    if (digits.length >= 13 && isCard(digits)) found = to + 1;
  }
  return found;
}

/** A North American number, said in its three parts, in ones and twos, or at once. */
function isNorthAmerican(parts: readonly Digits[]): boolean {
  if (!/^[2-9]\d\d[2-9]\d{6}$/.test(digitsOf(parts))) return false;
  if (parts.length === 1 || parts.every((part) => part.digits.length <= 2)) return true;
  const ends = new Set<number>();
  let length = 0;
  for (const part of parts) ends.add((length += part.digits.length));
  // 415 555 0123, 415 5550123, 415555 0123.
  return ends.has(3) || parts[0]!.digits.length === 6;
}

/** `floor`: where the number before it ends. What was said of that one says nothing of this. */
function findInRun(text: string, run: readonly Digits[], floor: number): Span[] {
  const spans: Span[] = [];
  const span = (from: number, to: number, label: HiddenLabel, letters = false) => {
    let { start } = run[from]!;
    if (letters) start -= LETTERS_BEFORE.exec(text.slice(Math.max(floor, start - 4), start))?.[0].length ?? 0;
    const { end } = run[to - 1]!;
    // The bracket of (415) goes with it.
    if (text[start - 1] === "(" && text.slice(start, end).includes(")")) start -= 1;
    spans.push({ start, end, label });
  };
  const all = digitsOf(run);
  const before = text.slice(Math.max(floor, run[0]!.start - BEFORE), run[0]!.start);
  const after = text.slice(run.at(-1)!.end, run.at(-1)!.end + 12);

  // What follows a card in the same breath is its date and its code: they go too.
  for (let from = 0; all.length >= 13 && from < run.length; from += 1) {
    const to = cardAt(run, from);
    if (to === null) continue;
    let end = to;
    for (let more = 0; end < run.length && (more += run[end]!.digits.length) <= AFTER_CARD_MAX; ) end += 1;
    span(from, end, "[card number]");
    // What is before it, and after, is looked at by itself.
    from = end - 1;
  }
  if (spans.length > 0) {
    const rest: Span[] = [];
    let at = 0;
    for (const card of spans) {
      const part: Digits[] = [];
      for (; at < run.length && run[at]!.end <= card.end; at += 1) if (run[at]!.end <= card.start) part.push(run[at]!);
      if (part.length > 0) for (const found of findInRun(text, part, floor)) rest.push(found);
      floor = card.end;
    }
    if (at < run.length) for (const found of findInRun(text, run.slice(at), floor)) rest.push(found);
    return inOrder([...rest, ...spans]);
  }
  if (isDate(run)) return spans;
  // Misheard by a digit, or only a part of it, it fails its check: the word before it is enough.
  if (all.length >= 8 && SAYS_CARD.test(before)) return span(0, run.length, "[card number]"), spans;
  if (all.length >= 3 && all.length <= 6 && SAYS_CODE.test(before)) return span(0, run.length, "[security code]"), spans;
  if (all.length >= 6 && SAYS_ID.test(before.replace(LETTERS_BEFORE, ""))) return span(0, run.length, "[ID number]", true), spans;
  if (all.length >= 6 && SAYS_ACCOUNT.test(before.replace(LETTERS_BEFORE, ""))) return span(0, run.length, "[bank account]", true), spans;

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

/** Punctuation, space, fillers and okays: nothing was said between here and the edge. */
const NOTHING_LOOSE = new RegExp(String.raw`^(?:[\s\p{P}]|\b(?:${FILLER}|${HEARD})\b)*$`, "iu");
/** From this many digits, a piece of a number cut at the edge of the audio goes too. */
const PIECE_MIN = 5;

/** …and from this many when what was said before tells what it is. */
const TOLD_PIECE_MIN = 3;

/** A piece of a number: said in parts, or long. One plain number, 25000, is an amount. `floor` as in `findInRun`. */
function isPiece(text: string, parts: readonly Digits[], floor: number): boolean {
  const { length } = digitsOf(parts);
  if (isDate(parts)) return false;
  if (length >= PIECE_MIN && (parts.length > 1 || length >= 7)) return true;
  const before = text.slice(Math.max(floor, parts[0]!.start - BEFORE), parts[0]!.start);
  return length >= TOLD_PIECE_MIN && [SAYS_CARD, SAYS_CODE, SAYS_ID, SAYS_ACCOUNT, SAYS_PHONE].some((said) => said.test(before.replace(LETTERS_BEFORE, "")));
}

/** The parts of a run that none of the spans from `next` on holds. */
function apart(run: readonly Digits[], taken: readonly Span[], next: number): Digits[] {
  let i = next;
  return run.filter((part) => {
    while (i < taken.length && taken[i]!.end <= part.start) i += 1;
    return !(taken[i] && taken[i]!.start < part.end);
  });
}

const inOrder = (spans: Span[]): Span[] => spans.sort((a, b) => a.start - b.start || b.end - a.end);
/** Of those that overlap, the first. */
function noOverlap(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const span of inOrder(spans)) if (out.length === 0 || span.start >= out.at(-1)!.end) out.push(span);
  return out;
}

// ── Cut inside a number, line by line ────────────────────────
//
// Live, the audio is cut every few seconds, and what is cut is easily
// misheard: "my phone number is 4143", then "I'm, I'm, I'm, 0, 1, 2, 3."

/**
 * Said to be one, in so many words, right before it: "my phone number is",
 * "call me on". Not "my number is 350", nor "on mobile it's 400". What comes
 * between may go over a line's end, not over a sentence's.
 */
const TOLD = new RegExp(
  String.raw`\b(?:(?:phone|telephone|mobile|cell|whatsapp|fax|card|visa|mastercard|amex|account|routing|passport|social security|national insurance|licen[cs]e|tax id|id|identity)\s+number(?:['’]?s)?|(?:my|your)\s+(?:phone|mobile|cell|card)\s+is|cvv|cvc|security code|verification code|pin(?:\s+(?:code|number))?|sort code|(?:call|text|reach|ring)\s+me\s+(?:on|at))\b(?:[\s,:'"#(+-]|\bplus\b|\b(?:is|it'?s|again|uh|um|erm|so|then|okay|ok|yes|yeah)\b)*$`,
  "i",
);
const isTold = (before: string): boolean => TOLD.test(before.replace(LETTERS_BEFORE, ""));
/** "call me at 1030"; "on 415" is how a number begins. */
const isClock = (before: string, digits: string): boolean => /^(?:[01]?\d|2[0-3])[0-5]\d$/.test(digits) && (/\bme\s+at\s*$/i.test(before) || (digits.length === 4 && /\bme\s+on\s*$/i.test(before)));
/** One word over and over: what the transcriber makes of half a word. */
const STUTTER = /^[\s\p{P}]*([\p{L}'’]+)(?:[\s\p{P}]+\1)+[\s\p{P}]*$/iu;
const ENDS_THERE = /^\s*(?:[.,;!?]|$)/;
/** Nor is it so many of something: "300 people", "one more thing". */
const NO_COUNT = new RegExp(String.raw`^\s*(?:[\p{P}]|$|(?:and|thanks?|thank|${FILLER}|${HEARD})\b)`, "iu");
const TOLD_AND_HIDDEN = /\[number\][\s\p{P}]*$/u;

/**
 * The piece of a number a line ends in when the words before it tell what it
 * is, and the piece the next line begins with. `taken` holds what is hidden
 * already.
 */
function findCut(texts: readonly string[], text: string, runs: readonly Digits[][], taken: readonly Span[]): Span[] {
  const spans: Span[] = [];
  let next = 0;
  let hidden = 0;
  let offset = 0;
  /** The last line with words ended in such a piece; `okay`: and only an okay came since. */
  let goesOn = false;
  let okay = false;
  for (const line of texts) {
    const end = offset + line.length;
    while (next < runs.length && runs[next]!.at(-1)!.end <= offset) next += 1;
    let cut = false;
    for (let n = next; n < runs.length && runs[n]![0]!.start < end; n += 1) {
      const run = runs[n]!;
      const [from, to] = [run[0]!.start, run.at(-1)!.end];
      // Cut within it: heard well, it goes on in the next line. What was told is what the line holds of it.
      const over = to > end;
      const here = over ? run.filter((part) => part.end <= end) : run;
      const digits = digitsOf(here);
      while (hidden < taken.length && taken[hidden]!.end <= from) hidden += 1;
      if (from < offset || digits.length < TOLD_PIECE_MIN || isDate(run) || (taken[hidden] && taken[hidden]!.start < to)) continue;
      const before = text.slice(Math.max(0, from - BEFORE), from);
      if (MONEY_BEFORE.test(before) || MONEY_AFTER.test(text.slice(to, to + 12))) continue;
      const lead = text.slice(offset, from);
      const counts = !NO_COUNT.test(text.slice(to, to + 16).split("\n")[0]!);
      const inParts = run.length > 2 || over;
      const continues =
        goesOn && (NOTHING_LOOSE.test(lead) || STUTTER.test(lead)) && (inParts || ENDS_THERE.test(text.slice(to, Math.min(end, to + 12)))) && (!okay || (inParts && !counts) || digits.length > 3);
      const told = (over || NOTHING_LOOSE.test(text.slice(to, end))) && isTold(before) && !isClock(before, digits);
      if (!continues && !told) continue;
      spans.push({ start: from, end: over && counts ? here.at(-1)!.end : to, label: "[number]" });
      cut ||= told;
    }
    const label = TOLD_AND_HIDDEN.exec(line);
    if (cut || (label && isTold(text.slice(Math.max(0, offset + label.index - BEFORE), offset + label.index)))) [goesOn, okay] = [true, false];
    else if (NOTHING_LOOSE.test(line)) okay ||= line.trim() !== "";
    // The rest of what began in the line before.
    else if (!(spans.length > 0 && spans.at(-1)!.start < offset && spans.at(-1)!.end > offset && NOTHING_LOOSE.test(text.slice(Math.min(end, spans.at(-1)!.end), end)))) goesOn = false;
    offset = end + 1;
  }
  return spans;
}

export interface HideOptions {
  /** The text begins or ends in the middle of the talk: what it holds of a number may be a piece. */
  cutAtStart?: boolean;
  cutAtEnd?: boolean;
  /** The audio was cut after each text. */
  cutAtLines?: boolean;
}

function find(text: string, options: HideOptions): Span[] {
  const runs = readRuns(text);
  // Addresses and IBANs hold digits of their own: they come first.
  const written: Span[] = findIbans(text, runs);
  for (const m of text.matchAll(EMAIL)) written.push({ start: m.index, end: m.index + m[0].length, label: "[email address]" });
  for (const m of text.matchAll(SPOKEN_EMAIL)) {
    const [name = ""] = m[0].split(/\s+at\s+/i);
    const told = SAID_DOT.test(m[0]) || LIKE_A_NAME.test(name) || SAYS_EMAIL.test(text.slice(Math.max(0, m.index - BEFORE), m.index));
    if (told && !(NOT_A_NAME.test(name) && !SAID_DOT.test(m[0]))) written.push({ start: m.index, end: m.index + m[0].length, label: "[email address]" });
  }
  // A card or a phone number read out while someone says "okay" between its
  // parts. The words between stay; the digits go, and the first has the label.
  for (const run of readRuns(text, BETWEEN_LOOSE)) {
    if (run.length < 2 || digitsOf(run).length < 10) continue;
    const pieces = piecesOf(text, run);
    if (pieces.length < 2) continue;
    // The parts one after another, each with the piece it is in: `at` only goes on.
    const parts = pieces.flatMap((piece, n) => piece.map((part) => ({ part, n })));
    let at = 0;
    for (const span of findInRun(text, run, 0)) {
      while (at < parts.length && parts[at]!.part.end <= span.start) at += 1;
      const first = at;
      while (at < parts.length && parts[at]!.part.end <= span.end) at += 1;
      if (span.label !== "[card number]" && span.label !== "[phone number]") continue;
      // "212 and 555 and 1234 people": a list.
      if (span.label === "[phone number]" && LIST.test(text.slice(span.start, span.end)) && !SAYS_PHONE.test(text.slice(Math.max(0, span.start - BEFORE), span.start))) continue;
      let label: Span["label"] = span.label;
      for (let from = first; from < at; ) {
        let to = from + 1;
        while (to < at && parts[to]!.n === parts[from]!.n) to += 1;
        written.push({ start: parts[from]!.part.start, end: parts[to - 1]!.part.end, label });
        label = "";
        from = to;
      }
    }
  }
  const taken = noOverlap(written);
  const found = [...taken];
  let next = 0;
  let floor = 0;
  for (const run of runs) {
    while (next < taken.length && taken[next]!.end <= run[0]!.start) next += 1;
    const free = taken[next] && taken[next]!.start < run.at(-1)!.end ? apart(run, taken, next) : run;
    if (free.length === 0) continue;
    const before = taken[next - 1]?.end ?? 0;
    const since = Math.max(floor, before <= free[0]!.start ? before : 0);
    const spans = findInRun(text, free, since);
    for (const span of spans) found.push(span);
    // What none of them holds, at an edge where the audio was cut.
    const head = options.cutAtStart && NOTHING_LOOSE.test(text.slice(0, free[0]!.start)) ? free.filter((part) => part.end <= (spans[0]?.start ?? Infinity)) : [];
    const tail = options.cutAtEnd && NOTHING_LOOSE.test(text.slice(free.at(-1)!.end)) ? free.filter((part) => part.start >= (spans.at(-1)?.end ?? 0)) : [];
    for (const [piece, from] of [[head, since], [spans.length === 0 && head.length > 0 && isPiece(text, head, since) ? [] : tail, spans.at(-1)?.end ?? since]] as const) {
      if (piece.length > 0 && isPiece(text, piece, from)) found.push({ start: piece[0]!.start, end: piece.at(-1)!.end, label: "[number]" });
    }
    if (spans.length > 0) floor = spans.at(-1)!.end;
  }
  if (options.cutAtEnd) {
    const half = halfIban(text, runs);
    if (half) return noOverlap([...found.filter((span) => span.start < half.start), half]);
  }
  return inOrder(found);
}

function findAll(texts: readonly string[], text: string, options: HideOptions): Span[] {
  const found = find(text, options);
  return options.cutAtLines ? inOrder([...found, ...findCut(texts, text, readRuns(text), found)]) : found;
}

/** A loosely joined run in the parts one voice read without a break. */
function piecesOf(text: string, run: readonly Digits[]): Digits[][] {
  const pieces: Digits[][] = [];
  for (const part of run) {
    const last = pieces.at(-1)?.at(-1);
    if (last && BETWEEN.test(text.slice(last.end, part.start))) pieces.at(-1)!.push(part);
    else pieces.push([part]);
  }
  return pieces;
}

/** `texts` again, from `text` that joins them, with each span's label in its place. */
function render(texts: readonly string[], text: string, found: readonly Span[]): string[] {
  if (found.length === 0) return [...texts];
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
    out.push(kept === part ? part : /^[\s\p{P}]*$/u.test(kept) && !kept.includes(UNFINISHED) && !kept.includes("]") ? "" : kept.replace(/ {2,}/g, " ").trim());
    offset = end + 1;
  }
  return out;
}

/**
 * The same texts, in the order they were said, without the numbers. One that
 * runs over several is found; its label stands in the first, and a text left
 * with nothing is empty.
 */
export function hideNumbers(texts: readonly string[], options: HideOptions = {}): string[] {
  const text = texts.join("\n");
  return render(texts, text, findAll(texts, text, options));
}

/** The letters an IBAN begins with, or an address half said: what comes next may go on with them. */
const HALF_AT_END = /(?:(?<![A-Za-z])[A-Z](?:[\s.-]?[A-Z]){1,3}|\b[\w+-]+\s+(?:at|dot))[\s.,-]*$/;

/** "double", before its digit. */
const TIMES_AT_END = /\b(?:double|triple)[\s.,-]*$/i;

/** The number a text ends in, though "okay" was said after it; null when it ends in none. */
function openRun(text: string): Digits[] | null {
  const run = readRuns(text, BETWEEN_LOOSE).at(-1);
  return run && NOTHING_LOOSE.test(text.slice(run.at(-1)!.end).replace(TIMES_AT_END, "")) ? run : null;
}

export interface LiveTexts {
  /** As they may be stored and shown now: a number that may go on is not there yet. */
  shown: string[];
  /** To read again with what comes next: numbers that are finished are gone from it for good. */
  kept: string[];
}

/** "The second one", "room 12": so little is no number yet, and showing it tells nothing. */
const SHOWN_MAX = 2;

/**
 * The last texts of a talk that goes on. A number they end in, whatever it
 * turns out to be, is shown as "…" until what follows says it is none.
 */
export function hideLive(texts: readonly string[], options: Pick<HideOptions, "cutAtStart"> = {}): LiveTexts {
  const text = texts.join("\n");
  const whole = find(text, options);
  const runs = readRuns(text);
  // Of a number that may go on, what follows decides: dollars, a year.
  const openAt = openRun(text)?.[0]!.start ?? Infinity;
  const found = inOrder([...whole, ...findCut(texts, text, runs, whole).filter((span) => span.start < openAt)]);
  const half = halfIban(text, runs);
  const tail = openRun(text);
  if (!half && !tail) {
    const done = render(texts, text, found);
    return { shown: done, kept: done };
  }
  const unfinished: Span[] = half ? [{ ...half, label: UNFINISHED }] : [];
  if (!half && digitsOf(tail!).length > SHOWN_MAX) {
    for (const piece of piecesOf(text, tail!)) {
      const parts = apart(piece, found, 0);
      if (parts.length > 0) unfinished.push({ start: parts[0]!.start, end: parts.at(-1)!.end, label: UNFINISHED });
    }
  }
  const open = Math.min(half?.start ?? Infinity, tail?.[0]!.start ?? Infinity);
  return {
    shown: render(texts, text, noOverlap([...found.filter((span) => !half || span.end <= half.start), ...unfinished])),
    kept: render(texts, text, found.filter((span) => span.end <= open)),
  };
}

/** Which of the texts holds the beginning of a number, or an address, that the next may go on with; null when none does. */
export function opensIn(texts: readonly string[]): number | null {
  const text = texts.join("\n");
  const starts = [openRun(text)?.[0]!.start, halfIban(text, readRuns(text))?.start, HALF_AT_END.exec(text)?.index, TIMES_AT_END.exec(text)?.index].filter((at) => at !== undefined);
  if (starts.length === 0) return null;
  const open = Math.min(...starts);
  let end = 0;
  return texts.findIndex((part) => open < (end += part.length + 1));
}
