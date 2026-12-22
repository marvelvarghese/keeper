-- keeper-release KR-7: templates (design section 5). A page marked as a
-- template is listed for the workspace, and using it copies it and its
-- sub-pages into new pages. The template stays an ordinary page in the tree.
-- A row goes when its page is purged. Every statement re-runnable.

CREATE TABLE IF NOT EXISTS kp_page_templates (
  page_id    TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- table kp_page_templates: One row per page marked as a template. Every query must scope by org_id.
-- column kp_page_templates.created_by: The public subject id of the member who marked it.

-- The workspace list of templates.
CREATE INDEX IF NOT EXISTS kp_page_templates_org_idx
  ON kp_page_templates (org_id, created_at);
