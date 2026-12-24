-- 881_pages_tasks_sharing_asked_again
-- A member's Tasks database now holds their to-dos too (keeper-knowledge KE-5).
-- Bounded context: pages
--
-- Whoever agreed to filling it though others can open it was asked about what
-- meetings add, and not about their to-dos. So the yes is taken back, and
-- Settings asks again. Until then nothing is added to it. A teamspace's is
-- shared by what it is, and nobody was asked.

UPDATE kp_role_databases SET shared_ok = 0 WHERE role = 'tasks' AND owner LIKE 'usr\_%' ESCAPE '\' AND shared_ok = 1;
