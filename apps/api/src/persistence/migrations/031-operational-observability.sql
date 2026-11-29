-- Operational data stays outside the business snapshot loaded by each request.
CREATE TABLE warehouse.client_diagnostics (
  id text PRIMARY KEY,
  user_id text REFERENCES warehouse.users(id) ON DELETE SET NULL,
  auth_session_id text REFERENCES warehouse.auth_sessions(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('runtime','unhandled_rejection','native_bridge','network_exhausted')),
  platform text NOT NULL CHECK (platform IN ('web','android','ios','windows')),
  release_version text NOT NULL CHECK (length(release_version) BETWEEN 1 AND 80),
  request_id text NOT NULL,
  trace_id text NOT NULL CHECK (trace_id ~ '^[a-f0-9]{32}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_diagnostics_recent ON warehouse.client_diagnostics(created_at DESC);
CREATE INDEX client_diagnostics_actor_rate ON warehouse.client_diagnostics(user_id,created_at DESC);

CREATE TABLE warehouse.operational_incidents (
  id text PRIMARY KEY,
  incident_key text NOT NULL UNIQUE,
  service text NOT NULL CHECK (service IN ('api','database','exchange','notifications','clients')),
  severity text NOT NULL CHECK (severity IN ('warning','critical')),
  state text NOT NULL CHECK (state IN ('open','resolved')),
  value numeric NOT NULL CHECK (value >= 0),
  threshold numeric NOT NULL CHECK (threshold >= 0),
  opened_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  resolved_at timestamptz,
  occurrences integer NOT NULL DEFAULT 1 CHECK (occurrences > 0)
);
CREATE INDEX operational_incidents_active ON warehouse.operational_incidents(state,last_seen_at DESC);
