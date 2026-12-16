CREATE TABLE IF NOT EXISTS queue_history (
 scope text NOT NULL, id text NOT NULL, digest text NOT NULL,
 observed_at timestamptz NOT NULL, kind text NOT NULL,
 body jsonb NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(scope,id));
-- next statement
CREATE TABLE IF NOT EXISTS queue_latest (
 scope text NOT NULL, signal text NOT NULL, observed_at timestamptz NOT NULL,
 record_id text NOT NULL, body jsonb NOT NULL, PRIMARY KEY(scope,signal));
-- next statement
CREATE TABLE IF NOT EXISTS queue_alarm_cursor (
 scope text, alarm_key text, epoch bigint NOT NULL, sequence bigint NOT NULL,
 record_id text NOT NULL, PRIMARY KEY(scope,alarm_key));
-- next statement
ALTER TABLE queue_history ENABLE ROW LEVEL SECURITY;
-- next statement
ALTER TABLE queue_latest ENABLE ROW LEVEL SECURITY;
-- next statement
ALTER TABLE queue_alarm_cursor ENABLE ROW LEVEL SECURITY;
-- next statement
REVOKE ALL ON queue_history, queue_latest, queue_alarm_cursor FROM PUBLIC;
-- next statement
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON queue_history, queue_latest, queue_alarm_cursor FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON queue_history, queue_latest, queue_alarm_cursor FROM authenticated;
  END IF;
END
$guard$;
