import { decodeRow } from "./schema.js";

/** Narrow SQL repositories; writes use the business command's existing client. */
export function createAuthRepository({ readClient, writeClient, onChange }) {
  const mutate = async (sql, values, signal = false) => {
    const result = await writeClient().query(sql, values);
    if (signal && result.rowCount) onChange();
    return result;
  };
  return {
    async authFindSession({ sessionId, userId }) {
      const { rows } = await readClient().query(
        `SELECT to_jsonb(u) actor,to_jsonb(s) session FROM warehouse.auth_sessions s
         JOIN warehouse.users u ON u.id=s.user_id WHERE s.id=$1 AND s.user_id=$2
         AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_active=1`,
        [sessionId, userId],
      );
      return rows[0]
        ? { user: decodeRow("users", rows[0].actor), session: rows[0].session }
        : null;
    },
    async authCreateSession(row) {
      await mutate(
        `INSERT INTO warehouse.auth_sessions(id,user_id,transport,device_hash,device_label,created_at,last_seen_at,expires_at,mfa_verified_at,last_ip,device_kind,browser_signature)
        VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11)`,
        [
          row.id,
          row.userId,
          row.transport,
          row.deviceHash,
          row.deviceLabel,
          row.createdAt,
          row.expiresAt,
          row.mfaVerifiedAt,
          row.ip,
          row.deviceKind,
          row.fingerprint,
        ],
        true,
      );
    },
    async authSaveRefreshToken(row) {
      await mutate(
        `INSERT INTO warehouse.auth_refresh_tokens(token_hash,session_id,created_at,expires_at) VALUES($1,$2,$3,$4)`,
        [row.tokenHash, row.sessionId, row.createdAt, row.expiresAt],
      );
    },
    async authFindRefreshToken(hash) {
      const { rows } = await readClient().query(
        `SELECT * FROM warehouse.auth_refresh_tokens WHERE token_hash=$1`,
        [hash],
      );
      return rows[0] ?? null;
    },
    async authUseRefreshToken(hash, replacement, at) {
      const result = await mutate(
        `UPDATE warehouse.auth_refresh_tokens SET used_at=$3,replaced_by_hash=$2 WHERE token_hash=$1 AND used_at IS NULL`,
        [hash, replacement, at],
      );
      return result.rowCount === 1;
    },
    async authTouchSession(id, at, details) {
      await mutate(
        `UPDATE warehouse.auth_sessions SET last_seen_at=$2, last_ip=COALESCE($3,last_ip),
         device_kind=COALESCE($4,device_kind), device_label=COALESCE($5,device_label),
         browser_signature=COALESCE($6,browser_signature) WHERE id=$1`,
        [id, at, details.ip, details.deviceKind, details.label, details.fingerprint],
      );
    },
    async authFindRefreshReceipt(sessionId, rotationId) {
      const { rows } = await readClient().query(
        `SELECT * FROM warehouse.auth_refresh_receipts WHERE session_id=$1 AND rotation_id=$2`,
        [sessionId, rotationId],
      );
      return rows[0] ?? null;
    },
    async authSaveRefreshReceipt(row) {
      await mutate(
        `INSERT INTO warehouse.auth_refresh_receipts(session_id,rotation_id,token_hash,response_ciphertext,expires_at) VALUES($1,$2,$3,$4,$5)`,
        [
          row.sessionId,
          row.rotationId,
          row.tokenHash,
          row.ciphertext,
          row.expiresAt,
        ],
      );
    },
    async authRevokeSession(id, reason) {
      const { rows } = await mutate(
        `UPDATE warehouse.auth_sessions SET revoked_at=COALESCE(revoked_at,now()),revoke_reason=COALESCE(revoke_reason,$2) WHERE id=$1 RETURNING *`,
        [id, reason],
        true,
      );
      return rows[0] ?? null;
    },
    async authRevokeUserSessions(userId, reason) {
      const result = await mutate(
        `UPDATE warehouse.auth_sessions SET revoked_at=now(),revoke_reason=$2 WHERE user_id=$1 AND revoked_at IS NULL`,
        [userId, reason],
        true,
      );
      return result.rowCount;
    },
    async authRevokeOtherSessions(userId, currentId, reason) {
      await mutate(
        `UPDATE warehouse.auth_sessions SET revoked_at=now(),revoke_reason=$3 WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL`,
        [userId, currentId, reason],
        true,
      );
    },
    async authMarkSessionMfa(id, at) {
      await mutate(
        `UPDATE warehouse.auth_sessions SET mfa_verified_at=$2 WHERE id=$1`,
        [id, at],
        true,
      );
    },
    async authListSessions(userId) {
      const { rows } = await readClient().query(
        `SELECT s.*,EXISTS(SELECT 1 FROM warehouse.auth_device_blocks b WHERE b.user_id=s.user_id AND b.device_hash=s.device_hash) device_blocked FROM warehouse.auth_sessions s WHERE s.user_id=$1 ORDER BY s.created_at DESC LIMIT 100`,
        [userId],
      );
      return rows;
    },
    async authGetSession(id) {
      const { rows } = await readClient().query(
        `SELECT * FROM warehouse.auth_sessions WHERE id=$1`,
        [id],
      );
      return rows[0] ?? null;
    },
    async authIsDeviceBlocked(userId, deviceHash) {
      const { rowCount } = await readClient().query(
        `SELECT 1 FROM warehouse.auth_device_blocks WHERE user_id=$1 AND device_hash=$2`,
        [userId, deviceHash],
      );
      return Boolean(rowCount);
    },
    async authBlockDevice(userId, deviceHash) {
      await mutate(
        `INSERT INTO warehouse.auth_device_blocks(user_id,device_hash,blocked_at) VALUES($1,$2,now()) ON CONFLICT(user_id,device_hash) DO NOTHING`,
        [userId, deviceHash],
      );
      await mutate(
        `UPDATE warehouse.auth_sessions SET revoked_at=COALESCE(revoked_at,now()),revoke_reason=COALESCE(revoke_reason,'device_blocked') WHERE user_id=$1 AND device_hash=$2`,
        [userId, deviceHash],
        true,
      );
    },
    async authUnblockDevice(userId, deviceHash) {
      await mutate(
        `DELETE FROM warehouse.auth_device_blocks WHERE user_id=$1 AND device_hash=$2`,
        [userId, deviceHash],
      );
    },
    async authRateLimit(namespace, key, limit, windowMs) {
      const { rows } = await mutate(
        `INSERT INTO warehouse.auth_rate_limits(namespace,bucket_key,count,window_ends_at) VALUES($1,$2,1,now()+$3*interval '1 millisecond')
        ON CONFLICT(namespace,bucket_key) DO UPDATE SET count=CASE WHEN warehouse.auth_rate_limits.window_ends_at<=now() THEN 1 ELSE warehouse.auth_rate_limits.count+1 END,
        window_ends_at=CASE WHEN warehouse.auth_rate_limits.window_ends_at<=now() THEN now()+$3*interval '1 millisecond' ELSE warehouse.auth_rate_limits.window_ends_at END RETURNING count,window_ends_at`,
        [namespace, key, windowMs],
      );
      return {
        allowed: rows[0].count <= limit,
        retryAt: rows[0].window_ends_at,
      };
    },
    async authCleanup() {
      await mutate(
        `DELETE FROM warehouse.auth_refresh_receipts WHERE expires_at<now()`,
      );
      await mutate(
        `DELETE FROM warehouse.auth_rate_limits WHERE window_ends_at<now()-interval '1 day'`,
      );
      await mutate(
        `DELETE FROM warehouse.auth_sessions WHERE expires_at<now()-interval '30 days'`,
      );
    },
    async authUseMfaCounter(userId, secretHash, counter) {
      const { rowCount } = await mutate(
        `INSERT INTO warehouse.auth_mfa_counters(user_id,secret_hash,last_counter) VALUES($1,$2,$3)
        ON CONFLICT(user_id,secret_hash) DO UPDATE SET last_counter=EXCLUDED.last_counter
        WHERE warehouse.auth_mfa_counters.last_counter<EXCLUDED.last_counter RETURNING user_id`,
        [userId, secretHash, counter],
      );
      return rowCount === 1;
    },
  };
}
