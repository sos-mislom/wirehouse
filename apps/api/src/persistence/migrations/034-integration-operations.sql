CREATE TABLE warehouse.integration_reports (
  _sequence bigint GENERATED ALWAYS AS IDENTITY,
  id text PRIMARY KEY,
  source_id text NOT NULL REFERENCES warehouse.accounting_sources(id) DEFERRABLE INITIALLY DEFERRED,
  kind text NOT NULL CHECK(kind IN ('reconciliation','bootstrap')),
  run_id text NOT NULL,
  status text NOT NULL CHECK(status IN ('ok','differences','failed')),
  payload_hash text NOT NULL,
  created_by text REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
  report jsonb NOT NULL CHECK(jsonb_typeof(report)='object'),
  created_at timestamptz NOT NULL,
  UNIQUE(source_id,kind,run_id)
);
CREATE INDEX integration_reports_source_created_idx ON warehouse.integration_reports(source_id,created_at DESC);
CREATE TABLE warehouse.integration_circuits (
  _sequence bigint GENERATED ALWAYS AS IDENTITY,
  id text PRIMARY KEY,
  service text NOT NULL,
  scope_key text NOT NULL,
  source_id text REFERENCES warehouse.accounting_sources(id) DEFERRABLE INITIALLY DEFERRED,
  state text NOT NULL CHECK(state IN ('closed','open','half_open')),
  last_error_code text,
  failure_token text,
  failure_count integer NOT NULL CHECK(failure_count>=0),
  failure_threshold integer NOT NULL CHECK(failure_threshold BETWEEN 1 AND 20),
  reset_after_ms integer NOT NULL CHECK(reset_after_ms BETWEEN 1000 AND 3600000),
  timeout_ms integer NOT NULL CHECK(timeout_ms BETWEEN 100 AND 120000),
  heartbeat_timeout_ms integer NOT NULL CHECK(heartbeat_timeout_ms BETWEEN 1000 AND 3600000),
  version integer NOT NULL CHECK(version>0),
  opened_at timestamptz,
  next_probe_at timestamptz,
  half_open_at timestamptz,
  last_failure_at timestamptz,
  last_success_at timestamptz,
  updated_at timestamptz NOT NULL,
  UNIQUE(service,scope_key)
);
CREATE INDEX integration_circuits_source_idx ON warehouse.integration_circuits(source_id,state);
ALTER TABLE warehouse.external_links ADD COLUMN source_deleted boolean NOT NULL DEFAULT false;
ALTER TABLE warehouse.external_links ADD COLUMN source_deleted_at timestamptz;
