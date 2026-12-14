import { createTotpUri, generateTotpSecret, verifyPassword } from "../auth.js";
import { issueBotLink, botLinkChannels, botLinkUrl, botStartPayload } from "../bot-links.js";
import { config } from "../config.js";
import { parseJsonBody } from "../http/body.js";
import { AuthPolicyError } from "../services/auth-transport.js";
import { sessionCountryCode } from "../services/session-device.js";
import { canManageAuthSessions } from "../services/auth-sessions.js";

export function createAuthRoutes({
  db,
  ok,
  json,
  unauthorized,
  forbidden,
  notFound,
  serviceUnavailable,
  sanitizeUser,
  createOtpCode,
  deliverPasswordResetCode,
  hashResetCode,
  normalizePhoneKey,
  deliverTenantOtp,
  requireAuth,
  authenticate,
  authSessions,
  authChallenges,
}) {
  const signIn = async (
    request,
    response,
    user,
    client,
    mfaVerified = false,
  ) => {
    db.markUserLoggedIn(user.id);
    const envelope = await authSessions.issueSession({
      user: db.getUserById(user.id),
      request,
      client,
      mfaVerified,
    });
    ok(
      response,
      authSessions.finishAuthentication(request, response, envelope),
    );
  };
  return async (request, response, url) => {
    const path = url.pathname,
      method = request.method;
    if (
      !path.startsWith("/api/auth/") &&
      path !== "/api/integrations/link-code" && path !== "/api/integrations/bot-links"
    )
      return false;
    try {
      if (path.startsWith("/api/auth/")) {
        authSessions.transport.configureCors(request, response);
        if (method !== "GET") authSessions.transport.assertOrigin(request);
      }
      if (method === "POST" && path === "/api/auth/tenant/password-login") {
        const body = await parseJsonBody(request),
          phone = normalizePhoneKey(body.phone);
        await authSessions.rateLimit(
          request,
          "tenant-password-login",
          phone,
          body.client,
        );
        const candidates = db.data.users.filter(
          (user) =>
            user.role === "tenant" &&
            user.is_active === 1 &&
            normalizePhoneKey(user.phone) === phone,
        );
        const user = candidates.length === 1 ? candidates[0] : null;
        if (!user || !verifyPassword(body.password, user.password_hash))
          throw new AuthPolicyError(
            "Неверный телефон или пароль",
            401,
            "INVALID_CREDENTIALS",
          );
        if (user.totp_enabled) {
          ok(
            response,
            authChallenges.createMfaChallenge(user, body.client, {
              loginPurpose: "tenant-password",
            }),
          );
          return true;
        }
        await signIn(request, response, user, body.client);
        return true;
      }
      if (method === "POST" && path === "/api/auth/tenant/verify-password-2fa") {
        const body = await parseJsonBody(request);
        await authSessions.rateLimit(request, "mfa-verify", body.mfaToken, null);
        const result = await authChallenges.verifyMfaChallenge(
          body.mfaToken,
          body.code,
          "tenant-password",
        );
        if (result.user.role !== "tenant")
          throw new AuthPolicyError(
            "Вход недоступен",
            401,
            "INVALID_CREDENTIALS",
          );
        await signIn(request, response, result.user, result.client, true);
        return true;
      }
      if (method === "POST" && path === "/api/auth/staff/login") {
        const body = await parseJsonBody(request);
        await authSessions.rateLimit(
          request,
          "staff-login",
          body.email.toLowerCase(),
          body.client,
        );
        const user = db.getUserByEmail(body.email);
        if (
          !user ||
          user.role === "tenant" ||
          user.is_active !== 1 ||
          !verifyPassword(body.password, user.password_hash)
        )
          throw new AuthPolicyError(
            "Неверный логин или пароль",
            401,
            "INVALID_CREDENTIALS",
          );
        if (user.role === "admin" && !user.totp_enabled) {
          ok(response, {
            ...authChallenges.createMfaChallenge(user, body.client, {
              enroll: true,
            }),
            user: { email: user.email, fullName: user.full_name },
          });
          return true;
        }
        if (user.totp_enabled) {
          ok(response, {
            ...authChallenges.createMfaChallenge(user, body.client),
            user: { email: user.email, fullName: user.full_name },
          });
          return true;
        }
        await signIn(request, response, user, body.client);
        return true;
      }
      if (
        method === "POST" &&
        ["/api/auth/staff/verify-2fa", "/api/auth/staff/enroll-2fa"].includes(
          path,
        )
      ) {
        const body = await parseJsonBody(request),
          enroll = path.endsWith("enroll-2fa"),
          token = enroll ? body.enrollmentToken : body.mfaToken;
        await authSessions.rateLimit(request, "mfa-verify", token, null);
        const result = await authChallenges.verifyMfaChallenge(
          token,
          body.code,
          enroll ? "enroll" : "login",
        );
        await signIn(request, response, result.user, result.client, true);
        return true;
      }
      if (method === "GET" && path === "/api/auth/csrf") {
        ok(response, await authSessions.csrf(request));
        return true;
      }
      if (method === "POST" && path === "/api/auth/refresh") {
        const input = await parseJsonBody(request);
        const result = await authSessions.refresh(request, input);
        ok(
          response,
          authSessions.finishAuthentication(request, response, result),
        );
        return true;
      }
      if (method === "POST" && path === "/api/auth/logout") {
        const input = await parseJsonBody(request),
          actor = authenticate(request);
        if (actor) await authSessions.revokeSession(actor, actor.authSessionId);
        else {
          const reference = await authSessions.refreshReference(request, input);
          await db.authRevokeSession(reference.session.id, "signed_out");
        }
        authSessions.transport.writeCookie(response, "", 0);
        ok(response, { success: true });
        return true;
      }
      if (method === "GET" && path === "/api/auth/me") {
        const actor = requireAuth(request, response);
        if (!actor) return true;
        ok(response, {
          user: sanitizeUser(actor),
          sessionId: actor.authSessionId,
        });
        return true;
      }
      if (method === "GET" && path === "/api/auth/session-users") {
        const actor = requireAuth(request, response);
        if (!actor) return true;
        if (!canManageAuthSessions(actor)) {
          forbidden(response);
          return true;
        }
        ok(response, {
          items: db.listUsers().map((user) => ({
            id: user.id,
            fullName: user.full_name,
            role: user.role,
          })),
        });
        return true;
      }
      if (method === "GET" && path === "/api/auth/sessions") {
        const actor = requireAuth(request, response);
        if (!actor) return true;
        const userId = url.searchParams.get("userId") ?? actor.id;
        if (userId !== actor.id && !canManageAuthSessions(actor)) {
          forbidden(response);
          return true;
        }
        const rows = await db.authListSessions(userId);
        ok(response, {
          items: rows.map((row) => ({
            id: row.id,
            deviceLabel: row.device_label,
            deviceKind: row.device_kind ?? null,
            ip: row.last_ip ?? null,
            countryCode: sessionCountryCode(row.last_ip),
            fingerprint: row.browser_signature ?? null,
            transport: row.transport,
            createdAt: row.created_at,
            lastSeenAt: row.last_seen_at,
            expiresAt: row.expires_at,
            revokedAt: row.revoked_at,
            current: row.id === actor.authSessionId,
            blocked: row.device_blocked,
          })),
        });
        return true;
      }
      if (method === "POST" && path === "/api/auth/sessions/revoke-all") {
        const actor = requireAuth(request, response);
        if (!actor) return true;
        const body = await parseJsonBody(request),
          userId = body.userId ?? actor.id;
        if (userId !== actor.id && !canManageAuthSessions(actor)) {
          forbidden(response);
          return true;
        }
        await db.authRevokeUserSessions(userId, "user_revoked_all");
        db.audit(actor, "auth_sessions_revoked", "users", userId, {});
        if (userId === actor.id)
          authSessions.transport.writeCookie(response, "", 0);
        ok(response, { success: true });
        return true;
      }
      const sessionAction = path.match(
        /^\/api\/auth\/sessions\/([a-zA-Z0-9-]+)\/(revoke|block-device|unblock-device)$/,
      );
      if (method === "POST" && sessionAction) {
        const actor = requireAuth(request, response);
        if (!actor) return true;
        await parseJsonBody(request);
        if (sessionAction[2] === "unblock-device") {
          if (!canManageAuthSessions(actor)) {
            forbidden(response);
            return true;
          }
          const row = await db.authGetSession(sessionAction[1]);
          if (!row) {
            notFound(response);
            return true;
          }
          await db.authUnblockDevice(row.user_id, row.device_hash);
          db.audit(actor, "auth_device_unblocked", "users", row.user_id, {
            sessionId: row.id,
          });
        } else
          await authSessions.revokeSession(actor, sessionAction[1], {
            blockDevice: sessionAction[2] === "block-device",
          });
        if (sessionAction[1] === actor.authSessionId)
          authSessions.transport.writeCookie(response, "", 0);
        ok(response, { success: true });
        return true;
      }
      if (method === "POST" && path === "/api/auth/password-reset/request") {
        const body = await parseJsonBody(request);
        await authSessions.rateLimit(
          request,
          "password-reset",
          body.email.toLowerCase(),
          body.client,
        );
        const user = db.getUserByEmail(body.email.toLowerCase());
        if (!user || user.role === "tenant") {
          ok(response, { success: true, channels: [] });
          return true;
        }
        const code = createOtpCode(),
          delivery = await deliverPasswordResetCode({ user, code });
        if (!delivery.delivered) {
          serviceUnavailable(response, "Восстановление пароля пока недоступно");
          return true;
        }
        db.createPasswordReset({
          userId: user.id,
          codeHash: hashResetCode({ userId: user.id, code }),
          expiresAt: new Date(
            Date.now() + config.passwordResetTtlMs,
          ).toISOString(),
        });
        ok(response, { success: true, channels: delivery.channels });
        return true;
      }
      if (method === "POST" && path === "/api/auth/password-reset/confirm") {
        const body = await parseJsonBody(request);
        await authSessions.rateLimit(
          request,
          "reset-verify",
          body.email.toLowerCase(),
          body.client,
        );
        const user = db.getUserByEmail(body.email.toLowerCase()),
          reset = user && db.getActivePasswordReset(user.id);
        if (!user || user.role === "tenant" || !reset || reset.attempts >= 5)
          throw new AuthPolicyError(
            "Код недействителен или истёк",
            401,
            "RESET_INVALID",
          );
        db.incrementPasswordResetAttempts(reset.id);
        if (
          reset.code_hash !==
          hashResetCode({ userId: user.id, code: body.code })
        )
          throw new AuthPolicyError(
            "Код недействителен или истёк",
            401,
            "RESET_INVALID",
          );
        db.updateUserPassword(user.id, body.password);
        db.consumePasswordReset(reset.id);
        await db.authRevokeUserSessions(user.id, "password_reset");
        ok(response, { success: true });
        return true;
      }
      if (method === "POST" && path === "/api/auth/tenant/request-otp") {
        const body = await parseJsonBody(request),
          phone = normalizePhoneKey(body.phone);
        await authSessions.rateLimit(request, "otp-send", phone, body.client);
        const user = db.getTenantUserByPhone(phone);
        if (!user) {
          notFound(response);
          return true;
        }
        const code = config.tenantOtpCode ?? createOtpCode(),
          delivery = await deliverTenantOtp({ user, phone, code });
        if (!delivery.delivered && !config.allowOtpWithoutDelivery) {
          serviceUnavailable(response, "Не получилось отправить код. Попробуйте позже или войдите по паролю.");
          return true;
        }
        authChallenges.saveOtp({ phone, code, channels: delivery.channels });
        ok(response, { success: true, channels: delivery.channels });
        return true;
      }
      if (method === "POST" && path === "/api/auth/tenant/verify-otp") {
        const body = await parseJsonBody(request),
          phone = normalizePhoneKey(body.phone);
        await authSessions.rateLimit(request, "otp-verify", phone, body.client);
        const user = db.getTenantUserByPhone(phone);
        if (!user)
          throw new AuthPolicyError(
            "Код недействителен или истёк",
            401,
            "OTP_INVALID",
          );
        authChallenges.verifyOtp(phone, body.otp);
        await signIn(request, response, user, body.client);
        return true;
      }
      if (method === "GET" && path === "/api/integrations/bot-links") {
        const user=requireAuth(request,response);if(!user)return true;
        ok(response,{channels:botLinkChannels(db,user,config)});return true;
      }
      if (method === "POST" && path === "/api/integrations/link-code") {
        const user = requireAuth(request, response);
        if (!user) return true;
        const body = await parseJsonBody(request);
        const channel=botLinkChannels(db,user,config).find(row=>row.id===body.channel);
        if(!channel?.available){serviceUnavailable(response,'Мессенджер пока не подключён');return true;}
        const link=issueBotLink(db,user,body.userId,body.channel);
        ok(response,{...link,url:botLinkUrl(body.channel,link.code,config),startPayload:botStartPayload(link.code)});
        return true;
      }
      if (method === "POST" && path === "/api/auth/2fa/setup") {
        const user = requireAuth(request, response);
        if (!user) return true;
        if (user.role === "tenant") {
          forbidden(response);
          return true;
        }
        const body = await parseJsonBody(request);
        if (
          !body.password ||
          !verifyPassword(body.password, user.password_hash)
        )
          throw new AuthPolicyError(
            "Подтвердите текущий пароль",
            401,
            "PASSWORD_CONFIRMATION_REQUIRED",
          );
        if (user.totp_enabled)
          await authChallenges.claimMfaCode(user, user.totp_secret, body.code);
        const secret = generateTotpSecret();
        db.setUserTotpPending(user.id, secret);
        ok(response, {
          secret,
          otpauthUrl: createTotpUri({
            issuer: config.totpIssuer,
            accountName: user.email ?? user.full_name,
            secret,
          }),
        });
        return true;
      }
      if (method === "POST" && path === "/api/auth/2fa/confirm") {
        const user = requireAuth(request, response);
        if (!user) return true;
        if (user.role === "tenant") {
          forbidden(response);
          return true;
        }
        const body = await parseJsonBody(request),
          fresh = db.getUserById(user.id);
        if (!fresh.totp_pending_secret)
          throw new AuthPolicyError(
            "Сначала начните подключение",
            409,
            "MFA_SETUP_REQUIRED",
          );
        await authChallenges.claimMfaCode(
          fresh,
          fresh.totp_pending_secret,
          body.code,
        );
        db.enableUserTotp(user.id);
        await db.authRevokeOtherSessions(
          user.id,
          user.authSessionId,
          "mfa_changed",
        );
        await db.authMarkSessionMfa(
          user.authSessionId,
          new Date().toISOString(),
        );
        ok(response, { user: sanitizeUser(db.getUserById(user.id)) });
        return true;
      }
      if (method === "POST" && path === "/api/auth/2fa/disable") {
        const user = requireAuth(request, response);
        if (!user) return true;
        if (user.role === "tenant" || user.role === "admin") {
          forbidden(
            response,
            "Для администратора двухфакторный вход обязателен",
          );
          return true;
        }
        const body = await parseJsonBody(request),
          fresh = db.getUserById(user.id);
        if (!verifyPassword(body.password, fresh.password_hash))
          throw new AuthPolicyError(
            "Неверный пароль",
            401,
            "INVALID_CREDENTIALS",
          );
        if (fresh.totp_enabled)
          await authChallenges.claimMfaCode(
            fresh,
            fresh.totp_secret,
            body.code,
          );
        db.disableUserTotp(user.id);
        await db.authRevokeOtherSessions(
          user.id,
          user.authSessionId,
          "mfa_changed",
        );
        ok(response, { user: sanitizeUser(db.getUserById(user.id)) });
        return true;
      }
      return false;
    } catch (error) {
      // Expected denials commit rate counters, consumed challenges and revoked
      // refresh families. Unexpected errors still roll the whole command back.
      if (!(error instanceof AuthPolicyError)) throw error;
      json(response, error.status, { error: error.message, code: error.code });
      return true;
    }
  };
}
