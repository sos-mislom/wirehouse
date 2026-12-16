import { createHmac } from "node:crypto";
import { AuthPolicyError } from "./auth-transport.js";

export function smsEnabled(config) {
  return Boolean(
    config.otpDeliveryChannels.includes("sms") &&
    config.smscApiKey &&
    !config.tenantOtpCode &&
    !config.allowOtpWithoutDelivery &&
    Number.isSafeInteger(config.smsDailyLimit) &&
    config.smsDailyLimit > 0 &&
    /^(?:[A-Za-z0-9 ._-]{1,11}|\d{12,15})?$/.test(config.smscSender),
  );
}

export function smsDestinationAllowed(config, phone) {
  return (
    /^\+79\d{9}$/.test(phone) ||
    (config.smsKazakhstan && /^\+7[67]\d{9}$/.test(phone))
  );
}

// Use the same durable counters as authentication, across devices and workers.
// Count attempts before calling the gateway. A timeout may already be billable.
async function reserveSms(db, config, phone) {
  for (const [scope, value, limit, windowMs] of [
    ["cooldown", phone, 1, 60_000],
    ["phone", phone, 5, 86_400_000],
    ["total", "all", config.smsDailyLimit, 86_400_000],
  ]) {
    const key = createHmac("sha256", config.jwtSecret)
      .update(`sms:${scope}:${value}`)
      .digest("hex");
    const { allowed } = await db.authRateLimit(
      `sms:${scope}`,
      key,
      limit,
      windowMs,
    );
    if (!allowed) {
      throw new AuthPolicyError(
        scope === "cooldown"
          ? "Повторную СМС можно запросить через минуту."
          : "Лимит СМС исчерпан. Выберите другой способ входа.",
        429,
        "SMS_RATE_LIMITED",
      );
    }
  }
}

export async function sendSmsCode({
  db,
  config,
  phone,
  code,
  request = fetch,
}) {
  if (
    !smsEnabled(config) ||
    !smsDestinationAllowed(config, phone) ||
    !/^\d{6}$/.test(code)
  )
    return false;
  await reserveSms(db, config, phone);
  const body = new URLSearchParams({
    apikey: config.smscApiKey,
    phones: phone.slice(1),
    mes: `Код входа в bytrix: ${code}. Никому не сообщайте код.`,
    charset: "utf-8",
    fmt: "3",
    ...(config.smscSender ? { sender: config.smscSender } : {}),
  });
  try {
    const response = await request("https://smsc.ru/sys/send.php", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(6000),
      redirect: "error",
    });
    if (!response.ok) return false;
    const data = await response.json();
    return (
      !data.error &&
      !data.error_code &&
      /^[1-9]\d*$/.test(String(data.id)) &&
      String(data.cnt) === "1"
    );
  } catch {
    // Never log provider payloads or retry an ambiguous submission.
    return false;
  }
}
