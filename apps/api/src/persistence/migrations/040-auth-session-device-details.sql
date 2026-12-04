-- Optional observations, retained only for the lifetime of the session row.
ALTER TABLE warehouse.auth_sessions ADD COLUMN last_ip inet;
ALTER TABLE warehouse.auth_sessions ADD COLUMN device_kind text CHECK (device_kind IN ('computer','phone','tablet'));
ALTER TABLE warehouse.auth_sessions ADD COLUMN browser_signature text CHECK (browser_signature ~ '^[0-9a-f]{24}$');
