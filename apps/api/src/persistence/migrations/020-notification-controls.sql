-- Inbox is mandatory. These controls apply only to optional external alerts.
ALTER TABLE warehouse.notification_events ADD COLUMN dedupe_key text;
CREATE UNIQUE INDEX notification_event_dedupe_key ON warehouse.notification_events(dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE TABLE warehouse.notification_preferences (
  _sequence bigserial UNIQUE,
  user_id text NOT NULL REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
  category text NOT NULL CHECK (category IN ('tickets','messages','readings','billing','documents')),
  push boolean NOT NULL,
  email boolean NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, category)
);
CREATE TABLE warehouse.notification_attempts (
  _sequence bigserial UNIQUE,
  id text PRIMARY KEY,
  delivery_id text NOT NULL REFERENCES warehouse.notification_deliveries(id) DEFERRABLE INITIALLY DEFERRED,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  status text NOT NULL CHECK (status IN ('sending','accepted','failed','unknown','skipped')),
  error_code text,
  outcomes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(outcomes)='array'),
  created_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (delivery_id, attempt_no)
);
CREATE INDEX notification_delivery_pending ON warehouse.notification_deliveries(status,created_at)
  WHERE channel IN ('push','email');
