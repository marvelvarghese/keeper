-- 260_meetings_templates
-- Workspace meeting templates (keeper-meetings, KG-8).
-- Bounded context: meetings
--
-- A template is a name plus Markdown instructions: the sections Enhance
-- writes after Summary, Decisions and Action items. Keeper's built-in
-- templates live in code (ids builtin:<slug>) and have no row; these are the
-- ones a workspace's owners and admins add. A deleted template keeps its row
-- (deleted_at set), so a past run's template_id still names something.
--
-- Conventions kept from the baseline: UUID TEXT primary keys (exposed as
-- tpl_<32hex>), ISO-8601 TEXT timestamps, every statement re-runnable, no
-- triggers, no cross-context foreign keys.

CREATE TABLE IF NOT EXISTS kg_templates (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  name         TEXT NOT NULL,
  instructions TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at   TEXT
);

-- table kg_templates: Every query must scope by org_id. At most 50 live templates per workspace, enforced by the insert.
-- column kg_templates.instructions: Markdown written by a workspace admin. Shapes Enhance's sections; never overrides its fixed rules.
-- column kg_templates.created_by: Public subject id of the actor (usr_... or a service principal), not a UUID.
-- column kg_templates.deleted_at: Set when deleted. A deleted template is not listed and Enhance refuses it.

-- A workspace's templates, oldest first
CREATE INDEX IF NOT EXISTS kg_templates_org_idx
  ON kg_templates (org_id, deleted_at, created_at);
