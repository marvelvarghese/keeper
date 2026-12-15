# blocks

Keeper's one BlockNote editor schema (KB-1): the block, inline content and style types a page may hold, declared once as plain data and built into both `pages-worker`'s server editor and `web-console-next`'s browser editor, plus `BLOCKS_SCHEMA_VERSION` (bump it on any change to the set or shape of the schema; see architecture.md) the Markdown converter (`@saas/blocks/markdown`), and a page's deterministic seed document (`@saas/blocks/seed`, KN-1).
