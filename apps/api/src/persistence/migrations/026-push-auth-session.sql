-- Legacy registrations remain unbound and cannot receive until re-registered
-- after a genuine authenticated sign-in. Never infer their owning session.
ALTER TABLE warehouse.push_devices ADD COLUMN auth_session_id text
  REFERENCES warehouse.auth_sessions(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX push_devices_auth_session ON warehouse.push_devices(auth_session_id);
