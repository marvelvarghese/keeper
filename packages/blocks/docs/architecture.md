# blocks — architecture

- `@saas/blocks/schema` exports plain-data block/inline configs (`callout`, `bookmark`, `pageLink`) and the exhaustive lists `KEEPER_BLOCK_TYPES` and `KEEPER_INLINE_TYPES`.
- `@saas/blocks/server` builds `keeperServerSchema` with stub renderers for `pages-worker`'s `ServerBlockNoteEditor`.
- `apps/web-console-next` builds its React specs from the same configs and types them against `KEEPER_BLOCK_TYPES` / `KEEPER_INLINE_TYPES`.
