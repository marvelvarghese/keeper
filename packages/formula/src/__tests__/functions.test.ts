import { describe, expect, it } from "vitest";
import { CATALOG, FUNCTIONS } from "../index.js";
import { runError, val } from "./helpers.js";

/** Every function in the allow-list, with formulas and what they give on ROW. */
const CASES: Record<string, Array<[string, unknown]>> = {
  // logic
  if: [
    ['if(prop("Done"), "yes", "no")', "no"],
    ["if(1 < 2, 1, 2)", 1],
    ["if(true, 1, empty)", 1],
    ["if(false, 1 / 0, 2)", 2], // the branch not taken never runs
  ],
  ifs: [
    ['ifs(prop("Budget") > 2000, "big", prop("Budget") > 1000, "medium", "small")', "medium"],
    ['ifs(false, "a", "else")', "else"],
  ],
  empty: [
    ['empty(prop("Blank"))', true],
    ['empty("")', true],
    ["empty([])", true],
    ["empty(0)", false],
    ["empty(false)", false],
    ['empty(prop("Name"))', false],
    ['prop("Blank").empty()', true],
  ],
  not: [
    ["not(true)", false],
    ['not(prop("Done"))', true],
  ],
  // text
  length: [
    ['length("héllo")', 5],
    ['length(prop("Tags"))', 3],
    ['prop("Name").length()', 11],
  ],
  concat: [
    ['concat("a", "b", "c")', "abc"],
    ['concat(prop("Tags"), ["c"])', ["b", "a", "b", "c"]],
  ],
  join: [
    ['join(prop("Tags"), "-")', "b-a-b"],
    ['join([1, 2, 3], ", ")', "1, 2, 3"],
    ['join([], "-")', ""],
  ],
  contains: [
    ['contains(prop("Name"), "plan")', true],
    ['contains("abc", "d")', false],
    ['contains(prop("Tags"), "a")', true],
  ],
  lower: [['lower("ABC")', "abc"]],
  upper: [['upper("abc")', "ABC"]],
  trim: [['trim("  a b  ")', "a b"]],
  replace: [
    ['replace("a.b.c", ".", "-")', "a-b.c"],
    ['replace("abc", "", "x")', "abc"],
    ['replace("a+b", "+", "(.*)")', "a(.*)b"], // literal, never a pattern
  ],
  replaceAll: [
    ['replaceAll("a.b.c", ".", "-")', "a-b-c"],
    ['replaceAll("aaa", "a", "bb")', "bbbbbb"],
    ['replaceAll("x", "", "y")', "x"],
  ],
  substring: [
    ['substring("keeper", 1, 3)', "ee"],
    ['substring("keeper", 2)', "eper"],
    ['substring("keeper", -3)', "per"],
    ['substring("keeper", 4, 100)', "er"],
  ],
  startsWith: [
    ['startsWith("keeper", "kee")', true],
    ['startsWith("keeper", "pe")', false],
  ],
  endsWith: [['endsWith("keeper", "per")', true]],
  repeat: [
    ['repeat("ab", 3)', "ababab"],
    ['repeat("ab", 0)', ""],
  ],
  format: [
    ["format(12.5)", "12.5"],
    ["format(true)", "true"],
    ['format(prop("Due"))', "2026-12-24"],
    ['format(prop("Tags"))', "b, a, b"],
    ['format(prop("Assignee"))', "Ada"],
    ['format(prop("Blank"))', ""],
  ],
  toNumber: [
    ['toNumber("42.5")', 42.5],
    ['toNumber(" 7 ")', 7],
    ['toNumber("abc")', null],
    ["toNumber(true)", 1],
    ['toNumber(parseDate("1970-01-02"))', 86_400_000],
  ],
  // number
  add: [["add(2, 3)", 5]],
  subtract: [["subtract(2, 3)", -1]],
  multiply: [["multiply(2, 3)", 6]],
  divide: [
    ["divide(3, 2)", 1.5],
    ["divide(1, 0)", null],
  ],
  mod: [
    ["mod(7, 3)", 1],
    ["mod(-7, 3)", -1],
  ],
  pow: [
    ["pow(2, 10)", 1024],
    ["pow(10, 400)", null], // overflow is empty
  ],
  round: [
    ["round(2.5)", 3],
    ["round(3.14159, 2)", 3.14],
    ["round(-1.5)", -2],
    ["round(1.005, 2)", 1.01],
    ["round(123456789012, 10)", 123456789012],
    ["round(1e300, 10)", 1e300],
  ],
  floor: [["floor(2.7)", 2]],
  ceil: [["ceil(2.1)", 3]],
  abs: [["abs(-4)", 4]],
  sqrt: [
    ["sqrt(16)", 4],
    ["sqrt(-1)", null],
  ],
  sign: [
    ["sign(-3)", -1],
    ["sign(0)", 0],
  ],
  min: [
    ["min(3, 1, 2)", 1],
    ['min(prop("Scores"))', 1],
    ["min([])", null],
  ],
  max: [
    ["max(3, 1, 2)", 3],
    ['max(prop("Scores"), 20)', 20],
  ],
  sum: [
    ['sum(prop("Scores"))', 16],
    ["sum()".replace("()", "([])"), 0],
  ],
  mean: [['mean(prop("Scores"))', 4]],
  median: [
    ['median(prop("Scores"))', 2.5],
    ["median(5, 1, 3)", 3],
  ],
  // date
  now: [["now()", "2026-12-22T15:30:00.000Z"]],
  today: [["today()", "2026-12-22"]],
  dateAdd: [
    ['dateAdd(prop("Due"), 3, "days")', "2026-12-27"],
    ['dateAdd(parseDate("2026-01-31"), 1, "months")', "2026-02-28"],
    ['dateAdd(parseDate("2024-02-29"), 1, "years")', "2025-02-28"],
    ['dateAdd(prop("Due"), 2, "hours")', "2026-12-24T02:00:00.000Z"],
    ['dateAdd(prop("Due"), 1, "quarter")', "2027-03-24"],
    ['dateAdd(prop("Due"), 1, "weeks")', "2026-12-31"],
  ],
  dateSubtract: [['dateSubtract(prop("Due"), 1, "months")', "2026-11-24"]],
  dateBetween: [
    ['dateBetween(prop("Due"), today(), "days")', 2],
    ['dateBetween(parseDate("2026-03-15"), parseDate("2026-01-20"), "months")', 1],
    ['dateBetween(parseDate("2026-01-20"), parseDate("2026-03-15"), "months")', -1],
    ['dateBetween(parseDate("2030-06-01"), parseDate("2026-06-02"), "years")', 3],
    ['dateBetween(parseDate("2026-06-01"), parseDate("2026-01-01"), "quarters")', 1],
    ['dateBetween(now(), today(), "minutes")', 930],
    ['dateBetween(now(), today(), "hours")', 15],
    ['dateBetween(parseDate("2026-01-15"), parseDate("2026-01-01"), "weeks")', 2],
    ['dateBetween(prop("Blank").fromTimestamp(), today(), "days")', null],
  ],
  dateStart: [['dateStart(dateRange(parseDate("2026-01-01"), parseDate("2026-01-05")))', "2026-01-01"]],
  dateEnd: [
    ['dateEnd(dateRange(parseDate("2026-01-01"), parseDate("2026-01-05")))', "2026-01-05"],
    ['dateEnd(prop("Due"))', "2026-12-24"],
  ],
  dateRange: [['dateRange(today(), prop("Due"))', ["2026-12-22", "2026-12-24"]]],
  formatDate: [
    ['formatDate(prop("Due"), "ddd, MMM DD YYYY")', "Thu, Dec 24 2026"],
    ['formatDate(now(), "YYYY-MM-DD HH:mm")', "2026-12-22 15:30"],
    ['formatDate(now(), "[at] HH")', "[at] 15"],
  ],
  parseDate: [
    ['parseDate("2026-02-03")', "2026-02-03"],
    ['parseDate("2026-02-03T10:20:30Z")', "2026-02-03T10:20:30.000Z"],
    ['parseDate("2026-02-03T10:20+02:00")', "2026-02-03T08:20:00.000Z"],
    ['parseDate("2026-02-30")', null],
    ['parseDate("soon")', null],
  ],
  year: [['year(prop("Due"))', 2026]],
  month: [['month(prop("Due"))', 12]],
  day: [['day(prop("Due"))', 24]],
  week: [
    ['week(parseDate("2026-01-01"))', 1],
    ['week(parseDate("2027-01-01"))', 53],
    ['week(prop("Due"))', 52],
  ],
  hour: [["hour(now())", 15]],
  minute: [["minute(now())", 30]],
  timestamp: [['timestamp(parseDate("1970-01-01T00:00:01Z"))', 1000]],
  fromTimestamp: [["fromTimestamp(0)", "1970-01-01T00:00:00.000Z"]],
  // list
  at: [
    ['at(prop("Tags"), 1)', "a"],
    ['at(prop("Tags"), -1)', "b"],
    ['at(prop("Tags"), 9)', null],
  ],
  first: [['first(prop("Scores"))', 3]],
  last: [['last(prop("Scores"))', 10]],
  slice: [
    ['slice(prop("Scores"), 1, 3)', [1, 2]],
    ['slice(prop("Scores"), 2)', [2, 10]],
  ],
  unique: [['unique(prop("Tags"))', ["b", "a"]]],
  includes: [
    ['includes(prop("Tags"), "a")', true],
    ['includes(prop("Scores"), 4)', false],
  ],
  count: [
    ['count(prop("Tags"))', 3],
    ['prop("Tags").unique().count()', 2],
  ],
  sort: [
    ['sort(prop("Scores"))', [1, 2, 3, 10]],
    ['sort(prop("Tags"))', ["a", "b", "b"]],
  ],
  reverse: [['reverse(prop("Scores"))', [10, 2, 1, 3]]],
  flat: [["flat([[1, 2], [3]])", [1, 2, 3]]],
  // person and page
  name: [['name(first(prop("Assignee")))', "Ada"]],
  email: [['first(prop("Assignee")).email()', "ada@example.com"]],
  title: [['title(first(prop("Project")))', "Keeper"]],
};

describe("every function in the allow-list", () => {
  it("has cases, and the cases name only real functions", () => {
    expect(Object.keys(CASES).sort()).toEqual([...FUNCTIONS.keys()].sort());
    expect(CATALOG.map((f) => f.name).sort()).toEqual([...FUNCTIONS.keys()].sort());
  });

  for (const [fn, cases] of Object.entries(CASES)) {
    describe(fn, () => {
      for (const [src, want] of cases) {
        it(src, () => {
          expect(val(src)).toEqual(want);
        });
      }
    });
  }
});

describe("run-time errors give empty with a code", () => {
  it.each([
    ["1 / 0", "div_zero"],
    ["divide(1, 0)", "div_zero"],
    ["5 % 0", "div_zero"],
    ['repeat("a", 101)', "invalid_argument"],
    ['repeat("x", -1)', "invalid_argument"],
    ['dateAdd(today(), 1, "fortnights")', "invalid_argument"],
    ['repeat(repeat("abcdefghij", 100), 3)', "text_too_long"],
    ['repeat("abcdefghij", 100) + repeat("abcdefghij", 100) + "x"', "text_too_long"],
  ])("%s → %s", (src, code) => {
    expect(runError(src)).toBe(code);
    expect(val(src)).toBeNull();
  });
});
