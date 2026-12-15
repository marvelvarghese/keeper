# blocks — runbook

When adding (or changing) a custom block, inline content or style type:
1. Declare its config in `packages/blocks/src/schema.ts`: add it to
   `KEEPER_CUSTOM_BLOCK_CONFIGS` / `KEEPER_CUSTOM_INLINE_CONFIGS` and its name
   to `KEEPER_BLOCK_TYPES` / `KEEPER_INLINE_TYPES` / `KEEPER_STYLE_TYPES`.
2. Register it in `packages/blocks/src/server.ts` and in
   `apps/web-console-next/src/components/editor/schema.tsx`, in the same PR
   (a missing or extra key fails typecheck on either side). Never `.extend()`
   either schema anywhere else.
3. Bump `BLOCKS_SCHEMA_VERSION` by one and add
   `tests/pages-worker/src/fixtures/schema-shape-v<N>.json` (the old files
   stay): write `schemaShape(keeperServerSchema)` as JSON, two-space indent.
4. If `tests/blocks/src/seed.test.ts` now fails its pin, the change alters
   the seed every new page starts from (KN-1): stop and read
   architecture.md, "The seed bytes are a contract". Do not re-pin it.
5. Run `cd tests/blocks && pnpm test`, `cd tests/pages-worker && pnpm test`
   (the parity test) and `cd tests/web-console-next && pnpm test`.
6. Bump the `# orun: redeploy` line of every Worker that bundles this
   package (pages-worker, mcp-worker, meetings-worker) and of
   web-console-next: CI plans only components whose own files changed.

Deploy pages-worker and the app together: until both are out, a page saved
by the newer one is read-only in the older one (by design, nothing is lost).
