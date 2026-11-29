-- Private authentication repositories: never part of the global business snapshot.
CREATE TABLE warehouse.auth_sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES warehouse.users(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  transport text NOT NULL CHECK (transport IN ('web','native')),
  device_hash text NOT NULL,
  device_label text NOT NULL CHECK (length(device_label) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  mfa_verified_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text
);
CREATE INDEX auth_sessions_user ON warehouse.auth_sessions(user_id,created_at DESC);
CREATE INDEX auth_sessions_device ON warehouse.auth_sessions(user_id,device_hash);
CREATE TABLE warehouse.auth_refresh_tokens (
  token_hash text PRIMARY KEY,
  session_id text NOT NULL REFERENCES warehouse.auth_sessions(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  replaced_by_hash text
);
CREATE INDEX auth_refresh_session ON warehouse.auth_refresh_tokens(session_id);
CREATE TABLE warehouse.auth_refresh_receipts (
  session_id text NOT NULL REFERENCES warehouse.auth_sessions(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  rotation_id text NOT NULL,
  token_hash text NOT NULL,
  response_ciphertext text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(session_id,rotation_id)
);
CREATE TABLE warehouse.auth_rate_limits (
  namespace text NOT NULL,
  bucket_key text NOT NULL,
  count integer NOT NULL CHECK (count > 0),
  window_ends_at timestamptz NOT NULL,
  PRIMARY KEY(namespace,bucket_key)
);
CREATE TABLE warehouse.auth_device_blocks (
  user_id text NOT NULL REFERENCES warehouse.users(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  device_hash text NOT NULL,
  blocked_at timestamptz NOT NULL,
  PRIMARY KEY(user_id,device_hash)
);
CREATE TABLE warehouse.auth_mfa_counters (
  user_id text NOT NULL REFERENCES warehouse.users(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  secret_hash text NOT NULL,
  last_counter bigint NOT NULL,
  PRIMARY KEY(user_id,secret_hash)
);

-- Re-enabling an account must not resurrect credentials from before its block.
CREATE FUNCTION warehouse.revoke_changed_credentials() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.is_active=1 AND NEW.is_active=0)
     OR OLD.password_hash IS DISTINCT FROM NEW.password_hash THEN
    UPDATE warehouse.auth_sessions
       SET revoked_at=COALESCE(revoked_at,clock_timestamp()),
           revoke_reason=COALESCE(revoke_reason,'account_changed')
     WHERE user_id=NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER auth_changed_credentials AFTER UPDATE ON warehouse.users
  FOR EACH ROW EXECUTE FUNCTION warehouse.revoke_changed_credentials();
