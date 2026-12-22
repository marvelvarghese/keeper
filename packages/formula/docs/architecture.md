# formula — architecture

A `turbo-package` component: TypeScript built by the turbo pipeline from
`packages/formula`.

- `lexer.ts` — tokens, and `tokenize` for syntax colouring (never throws).
- `parser.ts` — recursive descent over the grammar in design §1.5. It counts
  nodes (≤ 500) and depth (≤ 32) as it builds and bounds its own nesting, so
  no input recurses past the limits. Names outside the allow-list are parse
  errors; lambdas, `let`, regular expressions and relation walking say why.
- `check.ts` — types every node, resolves `prop("Name")` to a property id,
  and returns the result type, `volatile` (reads `now()`, `today()` or a
  volatile property) and `dependsOn`.
- `evaluate.ts` — a tree walk over the checked AST with a 10,000-step budget
  per row. Values are a closed tagged union (`types.ts`); text is capped at
  2,000 characters and lists at 1,000 items. A fault returns `empty` with its
  error code; `evaluate` never throws.
- `functions.ts` — the allow-list: each function's type rule and its run.

## Boundaries

No `eval`, no `Function`, no `RegExp` built from input, no I/O, no imports
outside the package; a test reads the sources and asserts it. Dates are UTC
on both sides.
