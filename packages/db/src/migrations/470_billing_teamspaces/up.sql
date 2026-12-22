-- keeper-teams KT-1: teamspaces are projects, and every plan now allows any
-- number of them. A plan's limits are copied into billing_entitlements when it
-- is assigned, so the copies made before this still say 3, 25 or 100.
-- Context: billing
-- Idempotent: running it again changes nothing.
-- Rows an operator set by hand (source override) and rows that switch projects
-- off (enabled 0) are left alone.
UPDATE billing_entitlements
   SET limit_value = NULL,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE entitlement_key = 'limit.projects'
   AND source = 'plan'
   AND enabled = 1
   AND limit_value IS NOT NULL;
