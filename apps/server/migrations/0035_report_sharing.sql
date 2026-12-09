-- Per-install sharing state, not tenant data: no workspace column and no row-level security.
CREATE TABLE escalator_report_sharing (
 id integer PRIMARY KEY CHECK (id=1),
 install_id uuid NOT NULL DEFAULT gen_random_uuid(),
 armed_at timestamptz,
 last_sent_at timestamptz
);
INSERT INTO escalator_report_sharing (id) VALUES (1);
