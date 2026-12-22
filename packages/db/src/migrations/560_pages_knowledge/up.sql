-- 560_pages_knowledge
-- Which databases hold the people, companies and tasks of a member
-- (keeper-knowledge KE-1, design 1).
-- Bounded context: pages
--
-- One row per owner and role. The page ids and the property ids are chosen
-- and written here before the pages are made, so a set-up that stops half way
-- goes on from where it was and two at once make the same pages. Whether a
-- page is still there, and still its owner to edit, is asked each time and
-- never stored: state only says what the member asked for.
--
-- Additive and re-runnable.

CREATE TABLE IF NOT EXISTS kp_role_databases (
  org_id      TEXT NOT NULL,
  owner       TEXT NOT NULL,
  role        TEXT NOT NULL,
  page_id     TEXT NOT NULL,
  columns     TEXT NOT NULL DEFAULT '{}',
  state       TEXT NOT NULL DEFAULT 'on',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (org_id, owner, role)
);

-- table kp_role_databases: The database each role of a member (or a teamspace) uses, and which of its columns Keeper fills.
-- column kp_role_databases.owner: The public id of a person (usr_) or a teamspace (prj_).
-- column kp_role_databases.role: home (the page that holds the databases), people, companies or tasks. No CHECK, more may come.
-- column kp_role_databases.columns: JSON, column key to property UUID. A key whose property is gone is skipped.
-- column kp_role_databases.state: on or off, as the member asked.
