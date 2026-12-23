-- keeper-teams KT-7: the API keys somebody made end when they leave the
-- workspace, and so do those made with these. This finds them by their maker.
CREATE INDEX IF NOT EXISTS service_principals_maker_idx
  ON identity_service_principals (org_id, created_by);
