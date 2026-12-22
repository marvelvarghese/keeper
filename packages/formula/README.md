# @saas/formula

Keeper's sandboxed formula language. See `docs/architecture.md`.

```ts
import { compile, evaluate, T } from "@saas/formula";

const c = compile('if(prop("Done"), "✓", format(prop("Budget") * 2))', {
  properties: [
    { id: "prop_a", name: "Done", type: T.boolean },
    { id: "prop_b", name: "Budget", type: T.number },
  ],
});
if (c.ok) evaluate(c.value, { prop_a: { t: "boolean", v: false }, prop_b: { t: "number", v: 3 } });
// → { value: { t: "text", v: "6" }, error: null }
```

`pnpm --filter @saas/formula test` runs the suite.
