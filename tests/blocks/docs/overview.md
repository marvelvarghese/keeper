# blocks-tests

Jest test suite verifying schema parity between `KEEPER_BLOCK_TYPES` / `KEEPER_INLINE_TYPES` and `keeperServerSchema`, the Markdown converter, and (KN-1) the deterministic page seed `seedUpdateForPage`: byte-identical across calls and across the workerd and browser bundles, pinned, and one root when applied twice.
