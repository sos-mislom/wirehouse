import crypto from "node:crypto";
import { sessionDeviceDetails } from "./session-device.js";
import { createToken, verifyToken } from "../auth.js";
import { AuthPolicyError, createAuthTransport } from "./auth-transport.js";
import { hasPermission } from "../../../../packages/contracts/src/permissions.ts";
export const canManageAuthSessions = (user) =>
  user.role === "admin" && hasPermission(user, "users.manage");

export const ACCESS_SECONDS = 15 * 60;
const FAMILY_MS = 30 * 24 * 60 * 60_000,
  REFRESH_MS = 7 * 24 * 60 * 60_000;
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
export const requiresMfa = (user) =>
  user.role === "admin" || Boolean(user.totp_enabled);
export function readAccessClaims(token, secret) {
  try {
    const claims = verifyToken(token, secret),
      now = Date.now() / 1000;
    return claims?.type === "access" &&
      claims.aud === "warehouse-api" &&
      typeof claims.sub === "string" &&
      typeof claims.sid === "string" &&
      /^[A-Za-z0-9-]{1,100}$/.test(claims.sid) &&
      Number.isFinite(claims.iat) &&
      claims.iat <= now + 30 &&
      Number.isFinite(claims.exp) &&
      claims.exp > now &&
      claims.exp - claims.iat <= ACCESS_SECONDS
      ? claims
      : null;
  } catch {
    return null;
  }
}
export function createAuthSessionsService({ db, config, sanitizeUser }) {
  const transport = createAuthTransport(config);
  const cipherKey = Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(config.jwtSecret),
      Buffer.alloc(0),
      Buffer.from("warehouse-refresh-receipt-v1"),
      32,
    ),
  );
  const seal = (value) => {
    const iv = crypto.randomBytes(12),
      cipher = crypto.createCipheriv("aes-256-gcm", cipherKey, iv);
    const body = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
    ]);
    return [iv, cipher.getAuthTag(), body]
      .map((v) => v.toString("base64url"))
      .join(".");
  };
  const open = (value) => {
    const [iv, tag, body] = value
      .split(".")
      .map((v) => Buffer.from(v, "base64url"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", cipherKey, iv);
    decipher.setAuthTag(tag);
    return JSON.parse(
      Buffer.concat([decipher.update(body), decipher.final()]).toString(),
    );
  };
  const audit = (user, action, extra = {}) =>
    db.audit(user, action, "users", user.id, extra);
  const currentSession = async ({ userId, sessionId }) => {
    const found = await db.authFindSession({ userId, sessionId });
    return found && (!requiresMfa(found.user) || found.session.mfa_verified_at)
      ? found
      : null;
  };
  const isSessionActive = async (reference) =>
    Boolean(await currentSession(reference));
  const authenticateAccess = async (token) => {
    const claims = readAccessClaims(token, config.jwtSecret);
    if (!claims) return null;
    const found = await currentSession({
      userId: claims.sub,
      sessionId: claims.sid,
    });
    return found
      ? {
          ...found.user,
          authSessionId: found.session.id,
          authSessionTransport: found.session.transport,
        }
      : null;
  };
  const deviceHash = (userId, deviceId) =>
    crypto
      .createHmac("sha256", config.jwtSecret)
      .update(`warehouse-device-v1:${userId}:${deviceId}`)
      .digest("hex");
  const accessEnvelope = (user, sessionId) => {
    const iat = Math.floor(Date.now() / 1000),
      exp = iat + ACCESS_SECONDS;
    return {
      token: createToken(
        {
          sub: user.id,
          role: user.role,
          sid: sessionId,
          type: "access",
          aud: "warehouse-api",
          iat,
        },
        config.jwtSecret,
        ACCESS_SECONDS,
      ),
      sessionId,
      userId: user.id,
      expiresAt: new Date(exp * 1000).toISOString(),
      user: sanitizeUser(user),
    };
  };
  const issueSession = async ({ user, client, request = undefined, mfaVerified = false }) => {
    if (requiresMfa(user) && !mfaVerified)
      throw new AuthPolicyError(
        "Подтвердите двухфакторный вход",
        401,
        "MFA_REQUIRED",
      );
    const descriptor = client ?? {
      transport: "web",
      deviceId: "unspecified",
      deviceLabel: "Браузер",
    };
    const binding = deviceHash(user.id, descriptor.deviceId);
    if (await db.authIsDeviceBlocked(user.id, binding))
      throw new AuthPolicyError(
        "Устройство заблокировано. Обратитесь к администратору.",
        403,
        "DEVICE_BLOCKED",
      );
    const id = crypto.randomUUID(),
      createdAt = new Date().toISOString(),
      expiresAt = new Date(Date.now() + FAMILY_MS).toISOString();
    const details = sessionDeviceDetails(request, transport, descriptor.transport, descriptor.fingerprint, user.id, config.jwtSecret);
    await db.authCreateSession({
      ...details,
      id,
      userId: user.id,
      transport: descriptor.transport,
      deviceHash: binding,
      deviceLabel: details.label ?? descriptor.deviceLabel,
      createdAt,
      expiresAt,
      mfaVerifiedAt: mfaVerified ? createdAt : null,
    });
    const refreshToken = crypto.randomBytes(32).toString("base64url");
    await db.authSaveRefreshToken({
      sessionId: id,
      tokenHash: hash(refreshToken),
      createdAt,
      expiresAt: new Date(Date.now() + REFRESH_MS).toISOString(),
    });
    audit(user, "auth_session_created", {
      sessionId: id,
      transport: descriptor.transport,
    });
    return {
      ...accessEnvelope(user, id),
      refreshToken,
      transport: descriptor.transport,
    };
  };
  const finishAuthentication = (request, response, envelope) => {
    const { refreshToken, transport: kind, ...body } = envelope;
    if (kind === "native") return { ...body, refreshToken };
    transport.configureCors(request, response);
    transport.writeCookie(
      response,
      refreshToken,
      Math.floor(REFRESH_MS / 1000),
    );
    return { ...body, csrfToken: transport.csrfToken(envelope.sessionId) };
  };
  const refreshReference = async (request, input) => {
    const value = input.refreshToken ?? transport.readCookie(request);
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value))
      throw new AuthPolicyError(
        "Войдите в аккаунт заново",
        401,
        "REFRESH_REQUIRED",
      );
    const tokenHash = hash(value),
      token = await db.authFindRefreshToken(tokenHash);
    if (!token || Date.parse(token.expires_at) <= Date.now())
      throw new AuthPolicyError(
        "Войдите в аккаунт заново",
        401,
        "REFRESH_EXPIRED",
      );
    const found = await db.authGetSession(token.session_id);
    if (!found)
      throw new AuthPolicyError("Сессия завершена", 401, "SESSION_REVOKED");
    const active = await currentSession({
      userId: found.user_id,
      sessionId: found.id,
    });
    if (!active)
      throw new AuthPolicyError("Сессия завершена", 401, "SESSION_REVOKED");
    if (found.transport === "web") {
      if (input.refreshToken)
        throw new AuthPolicyError(
          "Неверный способ обновления сессии",
          403,
          "AUTH_TRANSPORT_MISMATCH",
        );
      transport.assertCsrf(request, found.id);
    } else {
      if (!input.refreshToken)
        throw new AuthPolicyError(
          "Неверный способ обновления сессии",
          403,
          "AUTH_TRANSPORT_MISMATCH",
        );
      transport.assertOrigin(request);
    }
    return { ...active, refreshToken: value, tokenHash, token };
  };
  const refresh = async (request, input) => {
    const current = await refreshReference(request, input),
      { session, user, token, tokenHash } = current;
    const receipt = await db.authFindRefreshReceipt(
      session.id,
      input.rotationId,
    );
    if (receipt) {
      const result = open(receipt.response_ciphertext);
      if (
        Date.parse(receipt.expires_at) > Date.now() &&
        (receipt.token_hash === tokenHash ||
          hash(result.refreshToken) === tokenHash)
      )
        return result;
      if (!token.used_at)
        throw new AuthPolicyError(
          "Повторите обновление сессии",
          409,
          "ROTATION_ID_REUSED",
        );
    }
    if (token.used_at) {
      await db.authRevokeSession(session.id, "refresh_reuse");
      audit(user, "auth_refresh_reuse", { sessionId: session.id });
      throw new AuthPolicyError(
        "Сессия завершена. Войдите в аккаунт заново.",
        401,
        "REFRESH_REUSED",
      );
    }
    const replacement = crypto.randomBytes(32).toString("base64url"),
      stamp = new Date().toISOString();
    if (!(await db.authUseRefreshToken(tokenHash, hash(replacement), stamp)))
      throw new AuthPolicyError(
        "Повторите обновление сессии",
        409,
        "REFRESH_CONFLICT",
      );
    await db.authSaveRefreshToken({
      sessionId: session.id,
      tokenHash: hash(replacement),
      createdAt: stamp,
      expiresAt: new Date(
        Math.min(Date.now() + REFRESH_MS, Date.parse(session.expires_at)),
      ).toISOString(),
    });
    await db.authTouchSession(session.id, stamp, sessionDeviceDetails(
      request, transport, session.transport, input.fingerprint, user.id, config.jwtSecret,
    ));
    const result = {
      ...accessEnvelope(user, session.id),
      refreshToken: replacement,
      transport: session.transport,
    };
    await db.authSaveRefreshReceipt({
      sessionId: session.id,
      rotationId: input.rotationId,
      tokenHash,
      ciphertext: seal(result),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    return result;
  };
  const csrf = async (request) => {
    // Same-origin GET fetches may omit Origin. Cookie possession and SOP
    // protect this read; the state-changing refresh still requires both.
    transport.assertOrigin(request);
    const raw = transport.readCookie(request),
      token = raw && (await db.authFindRefreshToken(hash(raw)));
    const session = token && (await db.authGetSession(token.session_id));
    if (
      !session ||
      session.transport !== "web" ||
      !(await isSessionActive({
        userId: session.user_id,
        sessionId: session.id,
      }))
    )
      throw new AuthPolicyError(
        "Войдите в аккаунт заново",
        401,
        "REFRESH_REQUIRED",
      );
    return {
      csrfToken: transport.csrfToken(session.id),
      sessionId: session.id,
      userId: session.user_id,
    };
  };
  const revokeSession = async (actor, id, { blockDevice = false } = {}) => {
    const session = await db.authGetSession(id);
    if (
      !session ||
      (session.user_id !== actor.id && !canManageAuthSessions(actor))
    )
      throw new AuthPolicyError("Сессия не найдена", 404, "SESSION_NOT_FOUND");
    if (blockDevice)
      await db.authBlockDevice(session.user_id, session.device_hash);
    else await db.authRevokeSession(id, "user_revoked");
    audit(actor, blockDevice ? "auth_device_blocked" : "auth_session_revoked", {
      sessionId: id,
      userId: session.user_id,
    });
  };
  const rateLimit = async (request, purpose, identity, client) => {
    const bucket = (value) =>
      crypto
        .createHmac("sha256", config.jwtSecret)
        .update(`warehouse-rate-v1:${purpose}:${value}`)
        .digest("hex");
    const keys = [
      ["identity", identity, purpose === "otp-send" ? 5 : 10],
      ["ip", transport.clientIp(request), 100],
      [
        "device",
        client?.deviceId ?? `missing:${transport.clientIp(request)}`,
        client?.deviceId ? 20 : 100,
      ],
    ];
    let limited = false;
    for (const [kind, value, limit] of keys) {
      const result = await db.authRateLimit(
        `${purpose}:${kind}`,
        bucket(value),
        limit,
        15 * 60_000,
      );
      if (!result.allowed) limited = true;
    }
    if (limited)
      throw new AuthPolicyError(
        "Слишком много попыток. Подождите 15 минут.",
        429,
        "AUTH_RATE_LIMITED",
      );
  };
  return {
    transport,
    issueSession,
    finishAuthentication,
    isSessionActive,
    currentSession,
    authenticateAccess,
    refresh,
    refreshReference,
    csrf,
    revokeSession,
    rateLimit,
    deviceHash,
  };
}
