# keeper-databases-plus (KA) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KA1 — relations, rollups and formulas | KA-1 in review | |
| KA2 — timeline, gallery and chart views | | |
| KA3 — forms | | |

## KA-1 — as built

- `packages/formula` (`@saas/formula`, component `formula`, no
  dependencies): `parse`, `check` (and `compile`, the two together),
  `evaluate`, `tokenize` for the editor's colouring and `CATALOG` for its
  function list. Every function of design §1.5 is in the allow-list with a
  test; lambdas, `let`/`lets`, `test`/`match`, `style`/`unstyle`/`link`/`id`
  and `prop(…).prop(…)` are `unsupported` parse errors that say why.
- Limits as designed: source 2,000 characters; 500 nodes and depth 32,
  counted while parsing so nothing recurses past them; 10,000 steps per row
  (list functions cost one step per item, `sort` n·log n); text 2,000
  characters; lists 1,000 items; `repeat` 100. A limit or fault gives empty
  with the code (`step_limit`, `text_too_long`, `list_too_long`,
  `div_zero`, `type_mismatch`, `invalid_argument`); `evaluate` never throws.
- `check` resolves `prop("Name")` to the property id in the typed AST and
  returns `resultType` (number, text, boolean, date, list; a person or page
  result is text), `volatile` (now(), today(), or a volatile property) and
  `dependsOn`.
- An independent review (PR #140) found no way out of the sandbox and one
  contract break: a malformed row value could make `evaluate` throw. Now
  every row value is checked at `prop()` (its shape, text ≤ 2,000, at most
  1,001 values in a cell, nested ones included), comparisons and list
  functions cost steps by the size of what they touch, a result is written
  as its stored type (a person or page as text), `round` rounds half away
  from zero in decimal, units are looked up in a Map, `toNumber` takes
  decimals only, and anything unforeseen is empty with an error, never a
  throw.
- The vitest suite (`profile: verify` on dev) has 300 cases; one reads the
  package's sources and fails on `eval(`, `Function(`, `RegExp`, `fetch`,
  dynamic `import()`, `globalThis` or an import from outside the package.

## Departures from the design

- **KA-1: `empty(x)` is true for empty, `""` and `[]` only**, not for 0 or
  false as in Notion: a zero budget or an unchecked box is a value.
- **KA-1: `day(d)` is the day of the month** (1–31), and `month(d)` is 1–12.
  Notion's `day()` is the weekday; `formatDate(d, "ddd")` gives that.
- **KA-1: dates are UTC on both sides**, `today()` included, so the server
  and the browser agree; a formula never sees the viewer's time zone.
- **KA-1: a left-leaning chain of one operator level is one level deep**
  (`a + b + c + …`), so a sum of 60 properties parses; nesting that
  recurses (parentheses, calls, `^`, unary) still stops at 32.
- **KA-1: `sort` costs a quarter step per comparison**, so one sort of a
  1,000-item list leaves room in the 10,000-step budget.
- **KA-1: `contains` also takes a list** (then it is `includes`), and
  `concat` joins lists as well as text, as Notion's 2.0 functions do.
- **KA-1: text joined with `+` formats the other side** (`"Total: " + 3`);
  `+` between two non-text values needs numbers.
