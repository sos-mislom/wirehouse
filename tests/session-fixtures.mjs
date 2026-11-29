import crypto from "node:crypto";
import { createToken as signToken } from "../apps/api/src/auth.js";
import { ACCESS_SECONDS } from "../apps/api/src/services/auth-sessions.js";

export const fixtureSessionId = (userId) =>
  `fixture-${crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 48)}`;
// Business tests start with explicitly preauthenticated actors. The real
// session guard is unchanged: every token names a row seeded in its own DB.
export function createFixtureAccessToken(
  payload,
  secret,
  seconds = ACCESS_SECONDS,
) {
  return signToken(
    {
      ...payload,
      sid: payload.sid ?? fixtureSessionId(payload.sub),
      iat: Math.floor(Date.now() / 1000),
      type: "access",
      aud: "warehouse-api",
    },
    secret,
    seconds,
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
