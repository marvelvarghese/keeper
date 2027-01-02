// Pieces (keeper-apps KQ-2): the parts of a page that works like an app. One
// block type, `piece`, holds a kind and its settings as JSON text; what it
// shows is the workspace's ordinary databases, read and written as whoever
// looks at the page.
//
// The settings can be written by any member or agent who can edit the page,
// and by AI, so they are input: `parsePiece` is the one validator, used by
// the app before it draws one and by pages-worker before it stores one.
// `checkPiece` then holds it against the databases it names. There is no
// place in a piece for a link, markup or code.

import type { DateValue, PropertyType, PropertyValue } from "./databases.js";

/** The kinds, in the order they are offered. `chart` and `board` read a database like the rest; they are no saved views. */
export const PIECE_KINDS = ["header", "switch", "number", "goal", "add", "cards", "one", "days", "chart", "board", "deals", "leaf", "month"] as const;
export type PieceKind = (typeof PIECE_KINDS)[number];

/** Widths: a third, half, two thirds, full. On a narrow screen everything is full, but two numbers stand side by side. */
export const PIECE_SIZES = ["t", "m", "l", "x"] as const;
export type PieceSize = (typeof PIECE_SIZES)[number];

/** Keeper's option colours without yellow, which means "look here". */
export const PIECE_TONES = ["gray", "brown", "orange", "green", "blue", "purple", "pink", "red"] as const;
export type PieceTone = (typeof PIECE_TONES)[number];

/** The pictures a piece may use, by name. The app draws them; a name that is not here is refused. */
export const PIECE_ICONS = [
  "bed", "bell", "bike", "book", "book-open", "briefcase", "building", "bus", "cake", "calendar", "camera", "car", "cat", "check", "circle-check", "clock", "cloud-rain", "coffee",
  "credit-card", "dog", "dumbbell", "file", "film", "flame", "flower", "footprints", "fuel", "gift", "globe", "graduation-cap", "hammer", "handshake", "headphones", "heart", "home",
  "key", "laptop", "leaf", "lightbulb", "list", "luggage", "mail", "map-pin", "megaphone", "moon", "mountain", "music", "notebook", "package", "paintbrush", "palette", "phone", "piggy-bank",
  "pill", "plane", "receipt", "repeat", "rocket", "shirt", "shopping-basket", "shopping-cart", "smile", "sparkles", "sprout", "star", "store", "sun", "target", "ticket", "train", "trophy", "truck", "user",
  "users", "utensils", "wallet", "wrench", "zap",
] as const;
export type PieceIcon = (typeof PIECE_ICONS)[number];

/** A property of the piece's database by id (`prop_…`), or the row's own title. */
export type PieceProperty = string;

/** One condition on the rows. `is` and `not` hold option ids, `true` or `false`; `due` is a date that has come. */
export interface PieceWhere {
  prop: PieceProperty;
  is?: Array<string | boolean>;
  not?: Array<string | boolean>;
  due?: true;
  empty?: boolean;
}

/** A figure worked out from a database's rows. */
export interface PieceMeasure {
  /** The database, `pg_…`. */
  db: string;
  /** `streak` is days in a row, up to today, that have a row. */
  fn: "count" | "sum" | "average" | "min" | "max" | "streak";
  /** What is added up, or for a streak the date. Not for a count. */
  prop?: PieceProperty;
  /** Divided by the sum of this one: `sum` only, over rows that have both. */
  per?: PieceProperty;
  /** What the quotient is counted in, such as `km/l`. */
  unit?: string;
  /** Only rows of this week, month or year, by `on`. */
  over?: "week" | "month" | "year";
  /** The date `over` goes by. */
  on?: PieceProperty;
  where?: PieceWhere[];
}

/** What of a row is shown: quiet words, a figure at the end, a word in a box. */
export interface PieceFace {
  line?: PieceProperty[];
  end?: PieceProperty;
  badge?: PieceProperty;
  /** In large letters, where the name would be (`one`). */
  big?: PieceProperty;
}

/** Rows get the picture of their option of this property. */
export interface PiecePictures {
  prop: PieceProperty;
  /** By option id. */
  icons: Record<string, PieceIcon>;
}

/** A value a button sets: a property value, or today's date. */
export type PieceValue = PropertyValue | "@today";

interface Shared {
  label?: string;
  size?: PieceSize;
  tone?: PieceTone;
}

/** Every rows piece: its database, what one row is called, and its picture. */
interface Rows extends Shared {
  db: string;
  /** "fill", "deal": what one row is called. */
  noun?: string;
  icon?: PieceIcon;
  pictures?: PiecePictures;
  where?: PieceWhere[];
}

export type Piece =
  /** The page's face. The title is the page's own. */
  | ({ kind: "header"; look: "scene" | "band" | "badge" | "plain"; icon?: PieceIcon; db?: string; pictures?: PiecePictures; line?: PieceProperty[] } & Shared)
  /** Turns every piece over this database to one option. Each person's own; never saved in the page. */
  | ({ kind: "switch"; look: "pictures" | "words"; db: string; prop: PieceProperty; pictures?: PiecePictures } & Shared)
  | ({ kind: "number"; look: "tile" | "solid" | "plain" | "line"; of: PieceMeasure; all?: true; compare?: true } & Shared)
  /** `limit`: a figure to stay under, such as a budget. */
  | ({ kind: "goal"; look: "gauge" | "ring" | "bar"; of: PieceMeasure; goal: number; all?: true; limit?: true } & Shared)
  | ({ kind: "add"; look: "card" | "line"; ask: PieceProperty[] } & Rows)
  | ({ kind: "cards"; look: "rows" | "cards" | "big"; sort?: PieceProperty; down?: true; max?: number; face: PieceFace; tick?: PieceProperty } & Rows)
  /** The first row by `pick` (the soonest date, or the lowest number). `next` is asked for after the button. */
  | ({ kind: "one"; look: "tile" | "solid"; pick?: PieceProperty; face: PieceFace; act?: { label: string; icon?: PieceIcon; set: Record<PieceProperty, PieceValue> }; next?: PieceProperty[] } & Rows)
  | ({ kind: "days"; look: "week" | "grid"; on: PieceProperty } & Rows)
  /** `by`: week, month, each row by its title, or a select, status or relation property. */
  | ({ kind: "chart"; look: "bars" | "line" | "sides" | "donut"; of: PieceMeasure; by: "week" | "month" | "title" | PieceProperty; all?: true; grow?: true } & Shared)
  | ({ kind: "board"; look: "board"; by: PieceProperty; face: PieceFace } & Rows)
  /** Stages with their totals. In `done` a deal is won: `on` is set to today, and the follow-up `when` cleared. */
  | ({ kind: "deals"; look: "deals"; by: PieceProperty; sum: PieceProperty; when: PieceProperty; face: PieceFace; done?: { option: string; on?: PieceProperty } } & Rows)
  /** A day's page to turn. Its words are the row's own page. */
  | ({ kind: "leaf"; look: "leaf"; on: PieceProperty; mood: PieceProperty } & Rows)
  | ({ kind: "month"; look: "month"; on: PieceProperty; mood: PieceProperty } & Rows);

export type PieceOf<K extends PieceKind> = Extract<Piece, { kind: K }>;

/** What each kind may look like (the first is its own), how wide it may be, and the app it comes with. */
export const PIECE_RULES: { readonly [K in PieceKind]: { looks: readonly PieceOf<K>["look"][]; sizes: readonly PieceSize[]; app?: PieceAppId } } = {
  header: { looks: ["scene", "band", "badge", "plain"], sizes: ["x"] },
  switch: { looks: ["pictures", "words"], sizes: ["x", "m"] },
  number: { looks: ["tile", "solid", "plain", "line"], sizes: ["t", "m", "l"] },
  goal: { looks: ["gauge", "ring", "bar"], sizes: ["t", "m", "l", "x"] },
  add: { looks: ["card", "line"], sizes: ["t", "m", "x"] },
  cards: { looks: ["rows", "cards", "big"], sizes: ["t", "m", "l", "x"] },
  one: { looks: ["tile", "solid"], sizes: ["t", "m", "l", "x"] },
  days: { looks: ["week", "grid"], sizes: ["m", "l", "x"] },
  chart: { looks: ["bars", "line", "sides", "donut"], sizes: ["t", "m", "l", "x"] },
  board: { looks: ["board"], sizes: ["x"] },
  deals: { looks: ["deals"], sizes: ["x"], app: "crm" },
  leaf: { looks: ["leaf"], sizes: ["x"], app: "diary" },
  month: { looks: ["month"], sizes: ["m", "l", "x"], app: "diary" },
};

/** The apps a workspace turns on in Settings (KQ-5). */
export const PIECE_APPS = ["crm", "diary"] as const;
export type PieceAppId = (typeof PIECE_APPS)[number];

/** The most JSON one piece's settings take. */
export const PIECE_MAX_BYTES = 4 * 1024;
/** The most pieces on a page. */
export const PIECES_MAX = 24;
export const PIECE_LABEL_MAX = 40;

const PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;
const PROPERTY_ID_RE = /^prop_[0-9a-f]{32}$/;
const OPTION_ID_RE = /^opt_[0-9a-f]{32}$/;
/** A link, or anything that starts a tag. */
const NOT_WORDS_RE = /[a-z][a-z0-9+.-]*:\/\/|javascript:|data:|www\.|<\s*[/!?a-z]/i;
// Controls, and characters that turn or hide text.
const HIDDEN_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;

class Wrong extends Error {}
const wrong = (message: string): never => {
  throw new Wrong(message);
};

type Json = Record<string, unknown>;
const record = (v: unknown, what: string): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : wrong(`${what} must be an object`));

function words(v: unknown, what: string, max: number): string {
  if (typeof v !== "string" || v.trim() === "") return wrong(`${what} must be words`);
  if (v.length > max) return wrong(`${what} is longer than ${max} characters`);
  if (NOT_WORDS_RE.test(v) || HIDDEN_RE.test(v)) return wrong(`${what} may hold no link, markup or hidden character`);
  return v.trim();
}
const one = <T extends string>(v: unknown, list: readonly T[], what: string): T =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : wrong(`${what} must be one of ${list.join(", ")}`);
const databaseId = (v: unknown): string => (typeof v === "string" && PAGE_ID_RE.test(v) ? v : wrong("db must be a database's page id"));
const property = (v: unknown, what: string): string => (typeof v === "string" && (v === "title" || PROPERTY_ID_RE.test(v)) ? v : wrong(`${what} must be a property id`));
const list = <T>(v: unknown, what: string, min: number, max: number, each: (x: unknown) => T): T[] =>
  Array.isArray(v) && v.length >= min && v.length <= max ? v.map(each) : wrong(`${what} takes ${min} to ${max}`);
const flag = (v: unknown, what: string): true => (v === true ? true : wrong(`${what} is true or left out`));

/** Reads the keys of an object, and refuses the ones nobody asked for. */
class Keys {
  private readonly seen = new Set<string>();
  constructor(
    private readonly raw: Json,
    private readonly what: string,
  ) {}
  /** `key` read with `read`, or nothing when it is not there. */
  get<T>(key: string, read: (v: unknown, what: string) => T): T | undefined {
    this.seen.add(key);
    const v = this.raw[key];
    return v === undefined || v === null ? undefined : read(v, key);
  }
  must<T>(key: string, read: (v: unknown, what: string) => T): T {
    const v = this.get(key, read);
    return v === undefined ? wrong(`${this.what} needs ${key}`) : v;
  }
  done(): void {
    for (const key of Object.keys(this.raw)) if (!this.seen.has(key)) wrong(`${this.what} has no setting called "${key.slice(0, 40)}"`);
  }
}

/** Leaves out what is undefined (the types are exact about optional keys). */
function kept<T extends object>(o: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

const matches = (v: unknown, what: string): Array<string | boolean> =>
  list(v, what, 1, 20, (x) => (typeof x === "boolean" || (typeof x === "string" && OPTION_ID_RE.test(x)) ? x : wrong(`${what} takes option ids, true or false`)));

const where = (v: unknown): PieceWhere[] =>
  list(v, "where", 0, 5, (x) => {
    const k = new Keys(record(x, "where"), "where");
    const out = kept<PieceWhere>({
      prop: k.must("prop", property),
      is: k.get("is", matches),
      not: k.get("not", matches),
      due: k.get("due", flag),
      empty: k.get("empty", (b, what) => (typeof b === "boolean" ? b : wrong(`${what} is true or false`))),
    });
    k.done();
    return Object.keys(out).length === 2 ? out : wrong("a where takes one of is, not, due and empty");
  });

const measure = (v: unknown): PieceMeasure => {
  const k = new Keys(record(v, "of"), "of");
  const out = kept<PieceMeasure>({
    db: k.must("db", databaseId),
    fn: k.must("fn", (x) => one(x, ["count", "sum", "average", "min", "max", "streak"] as const, "fn")),
    prop: k.get("prop", property),
    per: k.get("per", property),
    unit: k.get("unit", (x) => words(x, "unit", 12)),
    over: k.get("over", (x) => one(x, ["week", "month", "year"] as const, "over")),
    on: k.get("on", property),
    where: k.get("where", where),
  });
  k.done();
  if (out.fn === "count" ? out.prop !== undefined : out.prop === undefined) wrong(out.fn === "count" ? "a count takes no prop" : `${out.fn} needs a prop`);
  if (out.per !== undefined && out.fn !== "sum") wrong("only a sum can be divided");
  if (out.over !== undefined && out.on === undefined) wrong("over needs on, the date it goes by");
  return out;
};

const face = (v: unknown): PieceFace => {
  const k = new Keys(record(v, "face"), "face");
  const out = kept<PieceFace>({
    line: k.get("line", (x) => list(x, "line", 0, 4, (p) => property(p, "line"))),
    end: k.get("end", property),
    badge: k.get("badge", property),
    big: k.get("big", property),
  });
  k.done();
  return out;
};

const icon = (v: unknown): PieceIcon => (typeof v === "string" && (PIECE_ICONS as readonly string[]).includes(v) ? (v as PieceIcon) : wrong(`there is no picture called "${String(v).slice(0, 40)}"`));

const pictures = (v: unknown): PiecePictures => {
  const k = new Keys(record(v, "pictures"), "pictures");
  const prop = k.must("prop", property);
  const icons = k.must("icons", (x) => {
    const entries = Object.entries(record(x, "icons"));
    if (entries.length > 20) wrong("icons takes at most 20");
    return Object.fromEntries(entries.map(([id, name]) => [OPTION_ID_RE.test(id) ? id : wrong("icons go by option id"), icon(name)]));
  });
  k.done();
  return { prop, icons };
};

const isDate = (v: unknown): v is DateValue => typeof v === "object" && v !== null && /^\d{4}-\d{2}-\d{2}$/.test(String((v as DateValue).start)) && Object.keys(v).length === 1;
const values = (v: unknown, what: string): Record<string, PieceValue> => {
  const entries = Object.entries(record(v, what));
  if (entries.length < 1 || entries.length > 6) wrong(`${what} takes 1 to 6 values`);
  return Object.fromEntries(
    entries.map(([id, x]) => {
      property(id, what);
      const fits = x === null || x === "@today" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)) || (typeof x === "string" && x.length <= 200 && !NOT_WORDS_RE.test(x)) || isDate(x);
      return [id, fits ? (x as PieceValue) : wrong(`${what} holds something that is no value`)];
    }),
  );
};

function utf8Length(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

export type ParsedPiece = { ok: true; piece: Piece } | { ok: false; error: string };

/** A piece's `kind` and `spec` props, checked whole: what may be drawn, or one sentence on why not. */
export function parsePiece(kind: unknown, spec: unknown): ParsedPiece {
  try {
    if (typeof kind !== "string" || !(PIECE_KINDS as readonly string[]).includes(kind)) return { ok: false, error: `there is no piece called "${String(kind).slice(0, 40)}"` };
    if (typeof spec !== "string") return { ok: false, error: "spec must be JSON text" };
    if (utf8Length(spec) > PIECE_MAX_BYTES) return { ok: false, error: `a piece takes at most ${PIECE_MAX_BYTES} bytes` };
    let raw: unknown;
    try {
      raw = JSON.parse(spec === "" ? "{}" : spec);
    } catch {
      return { ok: false, error: "spec is not valid JSON" };
    }
    return { ok: true, piece: read(kind as PieceKind, record(raw, "spec")) };
  } catch (e) {
    if (e instanceof Wrong) return { ok: false, error: `${String(kind)}: ${e.message}` };
    throw e;
  }
}

function read(kind: PieceKind, raw: Json): Piece {
  const k = new Keys(raw, `a ${kind}`);
  const rules = PIECE_RULES[kind];
  const look = k.get("look", (v) => one(v, rules.looks as readonly string[], "look")) ?? rules.looks[0]!;
  const shared = {
    kind,
    look,
    label: k.get("label", (v) => words(v, "label", PIECE_LABEL_MAX)),
    size: k.get("size", (v) => one(v, rules.sizes, "size")),
    tone: k.get("tone", (v) => one(v, PIECE_TONES, "tone")),
  };
  const rows = () => ({
    db: k.must("db", databaseId),
    noun: k.get("noun", (v) => words(v, "noun", 24)),
    icon: k.get("icon", icon),
    pictures: k.get("pictures", pictures),
    where: k.get("where", where),
  });
  const own = (): object => {
    switch (kind) {
      case "header": {
        const out = { icon: k.get("icon", icon), db: k.get("db", databaseId), pictures: k.get("pictures", pictures), line: k.get("line", (v) => list(v, "line", 0, 3, (p) => property(p, "line"))) };
        if (out.db === undefined && (out.pictures !== undefined || out.line !== undefined)) wrong("pictures and line need a db");
        return out;
      }
      case "switch":
        return { db: k.must("db", databaseId), prop: k.must("prop", property), pictures: k.get("pictures", pictures) };
      case "number":
        return { of: k.must("of", measure), all: k.get("all", flag), compare: k.get("compare", flag) };
      case "goal":
        return { of: k.must("of", measure), goal: k.must("goal", (v) => (typeof v === "number" && v > 0 && v <= 1e15 ? v : wrong("goal must be more than nothing"))), all: k.get("all", flag), limit: k.get("limit", flag) };
      case "add":
        return { ...rows(), ask: k.must("ask", (v) => list(v, "ask", 1, 4, (p) => property(p, "ask"))) };
      case "cards":
        return {
          ...rows(),
          sort: k.get("sort", property),
          down: k.get("down", flag),
          max: k.get("max", (v) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 50 ? (v as number) : wrong("max is 1 to 50"))),
          face: k.get("face", face) ?? {},
          tick: k.get("tick", property),
        };
      case "one":
        return {
          ...rows(),
          pick: k.get("pick", property),
          face: k.get("face", face) ?? {},
          act: k.get("act", (v) => {
            const a = new Keys(record(v, "act"), "act");
            const out = kept<{ label: string; icon?: PieceIcon; set: Record<string, PieceValue> }>({ label: a.must("label", (x) => words(x, "label", 24)), icon: a.get("icon", icon), set: a.must("set", values) });
            a.done();
            return out;
          }),
          next: k.get("next", (v) => list(v, "next", 0, 4, (p) => property(p, "next"))),
        };
      case "days":
        return { ...rows(), on: k.must("on", property) };
      case "chart":
        return { of: k.must("of", measure), by: k.must("by", (v) => (v === "week" || v === "month" ? v : property(v, "by"))), all: k.get("all", flag), grow: k.get("grow", flag) };
      case "board":
        return { ...rows(), by: k.must("by", property), face: k.get("face", face) ?? {} };
      case "deals":
        return {
          ...rows(),
          by: k.must("by", property),
          sum: k.must("sum", property),
          when: k.must("when", property),
          face: k.get("face", face) ?? {},
          done: k.get("done", (v) => {
            const d = new Keys(record(v, "done"), "done");
            const out = kept<{ option: string; on?: string }>({ option: d.must("option", (x) => (typeof x === "string" && OPTION_ID_RE.test(x) ? x : wrong("done needs an option id"))), on: d.get("on", property) });
            d.done();
            return out;
          }),
        };
      case "leaf":
      case "month":
        return { ...rows(), on: k.must("on", property), mood: k.must("mood", property) };
    }
  };
  const piece = kept<Record<string, unknown>>({ ...shared, ...own() }) as unknown as Piece;
  k.done();
  if (piece.kind === "chart" && piece.of.fn === "streak") wrong("a streak has no chart");
  if (piece.kind === "chart" && piece.of.on === undefined && (piece.by === "week" || piece.by === "month")) wrong("by week or month needs on, a date");
  return piece;
}

/** A piece as the block holds it. */
export function pieceProps(piece: Piece): { kind: PieceKind; spec: string } {
  const { kind, ...rest } = piece;
  return { kind, spec: JSON.stringify(rest) };
}

/** The databases a piece reads. */
export function pieceDatabase(piece: Piece): string | null {
  return "of" in piece ? piece.of.db : (piece.db ?? null);
}

/** What `checkPiece` needs to know of a database. */
export interface PieceDatabase {
  id: string;
  title: string;
  properties: ReadonlyArray<{ id: string; name: string; type: PropertyType; config?: { resultType?: string; options?: ReadonlyArray<{ id: string }> } }>;
}

const NUMBERS: readonly PropertyType[] = ["number", "formula", "rollup"];
const OPTIONS: readonly PropertyType[] = ["select", "status"];
/** What quick add can ask for. */
export const PIECE_ASKED: readonly PropertyType[] = ["text", "number", "select", "status", "date", "checkbox", "url", "email", "phone"];

/**
 * A parsed piece against its database: what it names must be there and of a
 * type that fits. The answer is sentences, for a person or for the AI that
 * wrote it; none means it can be drawn.
 */
export function checkPiece(piece: Piece, databases: readonly PieceDatabase[]): string[] {
  const out: string[] = [];
  const id = pieceDatabase(piece);
  if (id === null) return out;
  const db = databases.find((d) => d.id === id);
  if (!db) return ["This block's data is not here."];
  const need = (prop: string | undefined, types?: readonly PropertyType[], what = "another kind") => {
    if (prop === undefined || prop === "title") {
      if (prop === "title" && types) out.push(`The name of a row can't be used there: it needs ${what}.`);
      return;
    }
    const p = db.properties.find((x) => x.id === prop);
    if (!p) out.push(`${db.title} no longer has a property this block uses.`);
    else if (types && !types.includes(p.type)) out.push(`"${p.name}" can't be used there: it needs ${what}.`);
    else if (types === NUMBERS && p.type !== "number" && p.config?.resultType !== "number") out.push(`"${p.name}" works out to no number.`);
  };
  const option = (prop: string, x: string) => {
    const p = db.properties.find((y) => y.id === prop);
    if (p && !p.config?.options?.some((o) => o.id === x)) out.push(`"${p.name}" no longer has an option this block uses.`);
  };
  const conditions = (list: readonly PieceWhere[] | undefined) =>
    list?.forEach((w) => {
      need(w.prop, w.due ? ["date"] : undefined, "a date");
      for (const v of [...(w.is ?? []), ...(w.not ?? [])]) if (typeof v === "string") option(w.prop, v);
    });
  const shown = (f: PieceFace) => [...(f.line ?? []), f.end, f.badge, f.big].forEach((p) => need(p));
  if ("of" in piece) {
    const m = piece.of;
    if (m.fn === "streak") need(m.prop, ["date"], "a date");
    else if (m.fn !== "count") need(m.prop, NUMBERS, "a number");
    need(m.per, NUMBERS, "a number");
    need(m.on, ["date"], "a date");
    conditions(m.where);
  }
  if ("where" in piece) conditions(piece.where);
  if ("pictures" in piece && piece.pictures) need(piece.pictures.prop, OPTIONS, "a choice");
  switch (piece.kind) {
    case "header":
      piece.line?.forEach((p) => need(p));
      break;
    case "switch":
      need(piece.prop, OPTIONS, "a choice");
      break;
    case "add":
      piece.ask.forEach((p) => p !== "title" && need(p, PIECE_ASKED, "something that can be typed or chosen"));
      break;
    case "cards":
      need(piece.sort);
      need(piece.tick, ["checkbox"], "a checkbox");
      shown(piece.face);
      break;
    case "one":
      need(piece.pick, ["date", "number"], "a date or a number");
      shown(piece.face);
      for (const p of [...Object.keys(piece.act?.set ?? {}), ...(piece.next ?? [])]) need(p);
      break;
    case "days":
      need(piece.on, ["date"], "a date");
      break;
    case "chart":
      if (piece.by !== "week" && piece.by !== "month" && piece.by !== "title") need(piece.by, ["select", "status", "relation"], "a choice");
      break;
    case "board":
      need(piece.by, OPTIONS, "a choice");
      shown(piece.face);
      break;
    case "deals":
      need(piece.by, OPTIONS, "a choice");
      need(piece.sum, ["number"], "a number");
      need(piece.when, ["date"], "a date");
      shown(piece.face);
      if (piece.done) {
        option(piece.by, piece.done.option);
        need(piece.done.on, ["date"], "a date");
      }
      break;
    case "leaf":
    case "month":
      need(piece.on, ["date"], "a date");
      need(piece.mood, OPTIONS, "a choice");
      break;
  }
  return [...new Set(out)];
}
