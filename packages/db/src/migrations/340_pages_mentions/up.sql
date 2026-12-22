-- 340_pages_mentions
-- Who and what each block of a page mentions (keeper-collab KC-8, design §6).
-- Bounded context: pages
--
-- Rebuilt in the same batch as kp_blocks on every merge that changes the
-- document, from the projection: a person mention (the `mention` inline type)
-- is a `user` row, a link to a page (`pageLink`) a `page` row. The inbox
-- (KC-9) reads which people a block newly mentions; backlinks (keeper-sharing)
-- read the page rows.
--
-- Conventions kept from the baseline: raw UUIDs for org and page, public ids
-- (usr_..., pg_...) for targets, every statement re-runnable, no triggers, no
-- cross-context foreign keys.

CREATE TABLE IF NOT EXISTS kp_mentions (
  org_id      TEXT NOT NULL,
  page_id     TEXT NOT NULL,
  block_id    TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  PRIMARY KEY (page_id, block_id, target_kind, target_id)
);

-- table kp_mentions: Every query must scope by org_id.
-- column kp_mentions.target_kind: user or page.
-- column kp_mentions.target_id: The mentioned member's usr_ id, or the linked page's pg_ id.

-- Who mentions a person or links to a page, across a workspace.
CREATE INDEX IF NOT EXISTS kp_mentions_target_idx
  ON kp_mentions (org_id, target_kind, target_id);
