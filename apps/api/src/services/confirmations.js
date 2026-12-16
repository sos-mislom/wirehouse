import { createHash } from "node:crypto";
import { AuthPolicyError, secretEqual } from "./auth-transport.js";
import { sendSmsCode, smsDestinationAllowed, smsEnabled } from "./smsc.js";

// Keep compatibility with live password-reset challenges across a rollout.
const resetDigest = (userId, code, secret) =>
  createHash("sha256").update(`${userId}:${code}:${secret}`).digest("hex");

export function createConfirmations({
  db,
  config,
  authChallenges,
  createOtpCode,
  normalizePhoneKey,
  getMappedValue,
  sendTelegramText,
  sendVkText,
  sendWhatsAppOtp,
  sendEmail,
  sendSms = sendSmsCode,
}) {
  function tenantForPhone(phone) {
    const matches = db.data.users.filter(
      (user) =>
        user.role === "tenant" &&
        user.is_active === 1 &&
        normalizePhoneKey(user.phone) === phone,
    );
    return matches.length === 1 ? matches[0] : null;
  }

  // Resolve recipients from the account. The caller never supplies a recipient,
  // content or an arbitrary delivery provider.
  async function deliver(user, purpose, code, phone, channel) {
    const login = purpose === "tenant-login";
    if (channel === "sms") {
      if (
        !login ||
        !smsEnabled(config) ||
        !smsDestinationAllowed(config, phone)
      )
        return [];
      const accepted = await sendSms({ db, config, phone, code });
      return accepted ? ["sms"] : [];
    }

    const text = login
      ? `Код входа в bytrix: ${code}. Никому не сообщайте код.`
      : `Код восстановления пароля bytrix: ${code}. Если вы не запрашивали сброс, сообщите администратору.`;
    const tenant =
      login && user.tenant_id ? db.getTenant(user.tenant_id) : null;
    const bindings = db.getActiveOtpBindingsForUser(user);
    function recipient(id, legacy, mapping) {
      const bound = bindings.find((item) => item.channel === id)?.recipient_id;
      if (!login) return bound;
      return (
        bound ||
        legacy ||
        getMappedValue(mapping, phone, user.id, user.tenant_id)
      );
    }
    const tasks = [];
    const enabled = (id) => config.otpDeliveryChannels.includes(id);
    const telegram = recipient(
      "telegram",
      tenant?.telegram_chat_id,
      config.telegramOtpChatIds,
    );
    const vk = recipient("vk", tenant?.vk_user_id, config.vkOtpUserIds);
    if (enabled("telegram") && config.telegramBotToken && telegram)
      tasks.push([
        "telegram",
        () => sendTelegramText({ chatId: telegram, text }),
      ]);
    if (enabled("vk") && config.vkGroupToken && vk)
      tasks.push(["vk", () => sendVkText({ userId: vk, message: text })]);
    if (
      login &&
      enabled("whatsapp") &&
      config.whatsappAccessToken &&
      config.whatsappPhoneNumberId &&
      config.whatsappOtpTemplateName
    )
      tasks.push(["whatsapp", () => sendWhatsAppOtp({ phone, code })]);
    if (!login && config.notificationChannels.includes("email") && user.email)
      tasks.push([
        "email",
        () =>
          sendEmail({
            to: user.email,
            subject: "Код восстановления пароля bytrix",
            text,
          }),
      ]);
    const results = await Promise.allSettled(
      tasks.map(async ([, run]) => run()),
    );
    return tasks
      .filter((_, i) => results[i].status === "fulfilled")
      .map(([id]) => id);
  }

  async function requestTenantLogin(phone, channel = "messenger") {
    const user = tenantForPhone(phone);
    if (
      channel === "sms" &&
      (!smsEnabled(config) || !smsDestinationAllowed(config, phone))
    )
      throw new AuthPolicyError(
        "Для этого номера СМС недоступны. Выберите другой способ входа.",
        400,
        "SMS_UNAVAILABLE",
      );
    // Unknown, inactive or ambiguous accounts cannot incur charges.
    if (!user)
      return { success: true, channels: channel === "sms" ? ["sms"] : [] };
    const code = config.tenantOtpCode || createOtpCode();
    const channels = await deliver(user, "tenant-login", code, phone, channel);
    if (
      !channels.length &&
      (channel === "sms" || !config.allowOtpWithoutDelivery)
    )
      throw new AuthPolicyError(
        "Не получилось отправить код. Попробуйте позже или войдите по паролю.",
        503,
        "OTP_DELIVERY_FAILED",
      );
    authChallenges.saveOtp({ userId: user.id, phone, code, channels });
    return { success: true, channels };
  }

  function verifyTenantLogin(phone, code) {
    const user = tenantForPhone(phone);
    if (!user)
      throw new AuthPolicyError(
        "Код недействителен или истёк",
        401,
        "OTP_INVALID",
      );
    authChallenges.verifyOtp(phone, code, user.id);
    return user;
  }

  async function requestPasswordReset(email) {
    const user = db.getUserByEmail(email);
    if (!user || user.role === "tenant") return { success: true, channels: [] };
    const code = createOtpCode();
    const channels = await deliver(user, "password-reset", code);
    if (!channels.length)
      throw new AuthPolicyError(
        "Восстановление пароля пока недоступно",
        503,
        "RESET_DELIVERY_FAILED",
      );
    db.createPasswordReset({
      userId: user.id,
      codeHash: resetDigest(user.id, code, config.jwtSecret),
      expiresAt: new Date(Date.now() + config.passwordResetTtlMs).toISOString(),
    });
    return { success: true, channels };
  }

  function verifyPasswordReset(email, code) {
    const user = db.getUserByEmail(email);
    const reset = user && db.getActivePasswordReset(user.id);
    const invalid = () =>
      new AuthPolicyError("Код недействителен или истёк", 401, "RESET_INVALID");
    if (!user || user.role === "tenant" || !reset || reset.attempts >= 5)
      throw invalid();
    db.incrementPasswordResetAttempts(reset.id);
    if (
      !secretEqual(
        reset.code_hash,
        resetDigest(user.id, code, config.jwtSecret),
      )
    )
      throw invalid();
    db.consumePasswordReset(reset.id);
    return user;
  }

  return {
    tenantForPhone,
    requestTenantLogin,
    verifyTenantLogin,
    requestPasswordReset,
    verifyPasswordReset,
  };
}
