CREATE INDEX escalator_job_failed ON escalator_job (workspace_id, completed_at) WHERE state = 'failed';
CREATE INDEX escalator_outbox_failed ON escalator_outbox (workspace_id, completed_at) WHERE state = 'failed';
