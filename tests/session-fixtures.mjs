import crypto from "node:crypto";
import { createToken as signToken } from "../apps/api/src/auth.js";
import { ACCESS_SECONDS } from "../apps/api/src/services/auth-sessions.js";

export const fixtureSessionId = (userId) =>
  `fixture-${crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 48)}`;
// Business tests start with explicitly preauthenticated actors. The real
// session guard is unchanged: every token names a row seeded in its own DB.
// Some dev machines (WSL) briefly jump the wall clock forward. A token issued
// during such a jump carries an iat "from the future" and the server rightly
// rejects it. The monotonic clock does not jump, so take the earlier reading.
const stableNowSeconds = () =>
  Math.floor(
    Math.min(Date.now(), performance.timeOrigin + performance.now()) / 1000,
  );
export function createFixtureAccessToken(
  payload,
  secret,
  seconds = ACCESS_SECONDS,
) {
  const iat = stableNowSeconds();
  // signToken sets exp from Date.now(); shorten it so exp - iat stays `seconds`.
  const skew = Math.max(0, Math.floor(Date.now() / 1000) - iat);
  return signToken(
    {
      ...payload,
      sid: payload.sid ?? fixtureSessionId(payload.sub),
      iat,
      type: "access",
      aud: "warehouse-api",
    },
    secret,
    seconds - skew,
  );
}
export async function seedFixtureSessions(pool, users) {
  for (const user of users) {
    await pool.query(
      `INSERT INTO warehouse.auth_sessions(id,user_id,transport,device_hash,device_label,created_at,last_seen_at,expires_at,mfa_verified_at)
      VALUES($1,$2,'web',$3,'Тестовая сессия',now(),now(),now()+interval '1 day',now())`,
      [
        fixtureSessionId(user.id),
        user.id,
        crypto
          .createHash("sha256")
          .update(`fixture-device:${user.id}`)
          .digest("hex"),
      ],
    );
  }
}
