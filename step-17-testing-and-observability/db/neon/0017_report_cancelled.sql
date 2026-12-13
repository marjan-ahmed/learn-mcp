-- 0017: a report run can be cancelled (step 14, MCP Tasks).
--
-- tasks/cancel stops the Workflow instance and marks the row 'cancelled', so a
-- status check (get_report_status or tasks/get) can say so. Nothing else about
-- the table changes: same key, same row-level security, same grants.
--
-- status: ... as in 0016, plus
--         cancelled          stopped on request, or because the person who started it left the company; error says why

ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_status_check;
ALTER TABLE reports ADD CONSTRAINT reports_status_check
  CHECK (status IN ('queued', 'running', 'ready', 'awaiting_approval', 'published', 'refused', 'failed', 'cancelled'));
