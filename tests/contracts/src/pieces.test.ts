import { PIECE_KINDS, PIECE_MAX_BYTES, PIECE_RULES, checkPiece, parsePiece, pieceDatabase, pieceProps, type Piece, type PieceDatabase } from "@saas/contracts/pieces";

const hex = (n: number) => n.toString(16).padStart(32, "0");
const DB = `pg_${hex(1)}`;
const [DATE, CAR, AMOUNT, LITRES, DONE, WORDS, RATE] = [1, 2, 3, 4, 5, 6, 7].map((n) => `prop_${hex(n)}`) as [string, string, string, string, string, string, string];
const [HATCH, SCOOTER] = [`opt_${hex(1)}`, `opt_${hex(2)}`];

const FILLS: PieceDatabase = {
  id: DB,
  title: "Fills",
  properties: [
    { id: DATE, name: "Date", type: "date" },
    { id: CAR, name: "Vehicle", type: "select", config: { options: [{ id: HATCH }, { id: SCOOTER }] } },
    { id: AMOUNT, name: "Amount", type: "number" },
    { id: LITRES, name: "Litres", type: "number" },
    { id: DONE, name: "Paid", type: "checkbox" },
    { id: WORDS, name: "Note", type: "text" },
    { id: RATE, name: "Km per litre", type: "formula", config: { resultType: "number" } },
  ],
};

/** One of each kind. */
const PIECES: Piece[] = [
  { kind: "header", look: "scene", tone: "orange", icon: "car", db: DB, pictures: { prop: CAR, icons: { [HATCH]: "car", [SCOOTER]: "bike" } }, line: ["title", DATE] },
  { kind: "switch", look: "pictures", db: DB, prop: CAR },
  { kind: "number", look: "solid", size: "t", label: "Km per litre", of: { db: DB, fn: "sum", prop: AMOUNT, per: LITRES, unit: "km/l", over: "month", on: DATE }, compare: true },
  { kind: "goal", look: "gauge", size: "m", label: "This month", of: { db: DB, fn: "sum", prop: AMOUNT, over: "month", on: DATE }, goal: 12000, all: true, limit: true },
  { kind: "add", look: "card", label: "New fill", db: DB, noun: "fill", icon: "fuel", ask: [AMOUNT, LITRES] },
  { kind: "cards", look: "rows", db: DB, sort: DATE, down: true, max: 4, where: [{ prop: CAR, not: [SCOOTER] }], face: { line: [DATE], end: AMOUNT, badge: RATE }, tick: DONE },
  { kind: "one", look: "tile", db: DB, pick: DATE, face: { big: WORDS, end: AMOUNT }, act: { label: "Paid", icon: "check", set: { [DONE]: true, [DATE]: "@today" } }, next: [DATE] },
  { kind: "days", look: "grid", db: DB, on: DATE },
  { kind: "chart", look: "bars", of: { db: DB, fn: "sum", prop: AMOUNT, on: DATE }, by: "month", grow: true },
  { kind: "board", look: "board", db: DB, by: CAR, face: {} },
  { kind: "deals", look: "deals", db: DB, by: CAR, sum: AMOUNT, when: DATE, face: { end: AMOUNT }, done: { option: SCOOTER, on: DATE } },
  { kind: "leaf", look: "leaf", db: DB, on: DATE, mood: CAR },
  { kind: "month", look: "month", db: DB, on: DATE, mood: CAR },
];

const error = (kind: unknown, spec: unknown): string => {
  const parsed = parsePiece(kind, typeof spec === "string" ? spec : JSON.stringify(spec));
  return parsed.ok ? "" : parsed.error;
};

describe("@saas/contracts/pieces (KQ-2)", () => {
  it("has one of each kind here", () => {
    expect(PIECES.map((p) => p.kind)).toEqual([...PIECE_KINDS]);
    expect(Object.keys(PIECE_RULES)).toEqual([...PIECE_KINDS]);
  });

  it.each(PIECES.map((p) => [p.kind, p] as const))("reads back what it writes, and fits its data: %s", (_, piece) => {
    const { kind, spec } = pieceProps(piece);
    expect(parsePiece(kind, spec)).toEqual({ ok: true, piece });
    expect(pieceDatabase(piece)).toBe(DB);
    expect(checkPiece(piece, [FILLS])).toEqual([]);
  });

  it("gives a piece its kind's own look when it names none", () => {
    const parsed = parsePiece("header", "");
    expect(parsed).toEqual({ ok: true, piece: { kind: "header", look: "scene" } });
  });

  it.each([
    ["sidebar", {}, /no piece called "sidebar"/],
    ["constructor", {}, /no piece/],
    ["goal", { look: "pie", of: { db: DB, fn: "count" }, goal: 3 }, /look must be one of gauge, ring, bar/],
    ["goal", { of: { db: DB, fn: "count" }, goal: 0 }, /goal must be more/],
    ["goal", { of: { db: "https://example.com", fn: "count" }, goal: 3 }, /db must be/],
    ["number", { of: { db: DB, fn: "median", prop: AMOUNT } }, /fn must be one of/],
    ["number", { of: { db: DB, fn: "sum" } }, /sum needs a prop/],
    ["number", { of: { db: DB, fn: "count", over: "month" } }, /over needs on/],
    ["number", { of: { db: DB, fn: "count" }, size: "x" }, /size must be one of/],
    ["number", { of: { db: DB, fn: "count" }, onclick: "x" }, /no setting called "onclick"/],
    ["number", { of: { db: DB, fn: "count", sql: "x" } }, /no setting called "sql"/],
    ["number", { of: { db: DB, fn: "count" }, label: "See https://example.com" }, /no link/],
    ["number", { of: { db: DB, fn: "count" }, label: "<img src=x>" }, /no link, markup/],
    ["number", { of: { db: DB, fn: "count" }, label: "a\u202eb" }, /hidden/],
    ["number", { of: { db: DB, fn: "count" }, label: "x".repeat(41) }, /longer than 40/],
    ["number", { of: { db: DB, fn: "count" }, tone: "yellow" }, /tone must be/],
    ["add", { db: DB, ask: [] }, /ask takes 1 to 4/],
    ["add", { db: DB, ask: ["name"] }, /ask must be a property id/],
    ["cards", { db: DB, icon: "skull" }, /no picture called "skull"/],
    ["cards", { db: DB, where: [{ prop: CAR, is: ["Hatch"] }] }, /option ids/],
    ["cards", { db: DB, where: [{ prop: CAR }] }, /one of is, not, due and empty/],
    ["one", { db: DB, act: { label: "Go", set: {} } }, /1 to 6 values/],
    ["one", { db: DB, act: { label: "Go", set: { [WORDS]: "javascript:alert(1)" } } }, /no value/],
    ["one", { db: DB, act: { label: "Go", url: "https://example.com", set: { [DONE]: true } } }, /no setting called "url"/],
    ["header", { line: ["title"] }, /need a db/],
    ["chart", { of: { db: DB, fn: "streak", prop: DATE }, by: "month" }, /streak has no chart/],
    ["chart", { of: { db: DB, fn: "count" }, by: "month" }, /needs on/],
  ])("refuses a %s of %j", (kind, spec, message) => {
    expect(error(kind, spec)).toMatch(message);
  });

  it("refuses more than 4 KB, bad JSON and what is no text", () => {
    expect(error("header", `{"label":"${"x".repeat(PIECE_MAX_BYTES)}"}`)).toMatch(/at most 4096/);
    expect(error("header", "{")).toMatch(/not valid JSON/);
    expect(error("header", "[]")).toMatch(/must be an object/);
    expect(parsePiece("header", 4).ok).toBe(false);
  });

  it("says in a sentence what no longer fits its data", () => {
    const sum = (prop: string): Piece => ({ kind: "number", look: "tile", of: { db: DB, fn: "sum", prop } });
    expect(checkPiece(sum(AMOUNT), [])).toEqual(["This block's data is not here."]);
    expect(checkPiece(sum(WORDS), [FILLS])).toEqual(['"Note" can\'t be used there: it needs a number.']);
    expect(checkPiece(sum(`prop_${hex(99)}`), [FILLS])).toEqual(["Fills no longer has a property this block uses."]);
    expect(checkPiece({ kind: "board", look: "board", db: DB, by: DATE, face: {} }, [FILLS])).toEqual(['"Date" can\'t be used there: it needs a choice.']);
    expect(checkPiece({ kind: "cards", look: "rows", db: DB, face: {}, where: [{ prop: CAR, is: [`opt_${hex(9)}`] }] }, [FILLS])).toEqual(['"Vehicle" no longer has an option this block uses.']);
    const text = { ...FILLS, properties: FILLS.properties.map((p) => (p.id === RATE ? { ...p, config: { resultType: "text" } } : p)) };
    expect(checkPiece(sum(RATE), [text])).toEqual(['"Km per litre" works out to no number.']);
  });
});
