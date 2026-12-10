# blocks — runbook

When adding a new custom block or inline type:
1. Declare its config in `packages/blocks/src/schema.ts` and add its name to `KEEPER_BLOCK_TYPES` or `KEEPER_INLINE_TYPES`.
2. Register it in `packages/blocks/src/server.ts` and `apps/web-console-next/src/components/editor/schema.tsx` in the same PR.
3. Run `cd tests/blocks && pnpm test` and `cd tests/pages-worker && pnpm test`.
