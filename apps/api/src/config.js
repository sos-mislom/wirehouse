import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createUploadPolicies } from "./services/upload-policy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../../..");
const defaultDataPath = path.resolve(__dirname, "../data");

const loadEnvFile = (filePath) => {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    const key = trimmed.slice(0, separatorIndex).trim();
    const rawValue = trimmed.slice(separatorIndex + 1).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }

    process.env[key] = rawValue.replace(/^['"]|['"]$/g, "");
  }
};

[
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../../.env"),
  path.resolve(__dirname, "../../../.env"),
].forEach(loadEnvFile);

const toNumber = (value, fallback) => {
  const parsed = Number(value);
  if (value === undefined) return fallback;
  if (!String(value).trim() || !Number.isFinite(parsed) || parsed <= 0)
    throw new Error("Invalid numeric configuration value");
  return parsed;
};

const toList = (value) =>
  String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const toJsonObject = (value) => {
  if (!value) {
    return {};
  }

  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Expected JSON object configuration");
    return parsed;
  } catch {
    throw new Error("Invalid JSON configuration");
  }
};

const resolveWorkspacePath = (value, fallback) => {
  const candidate = String(value ?? fallback ?? "").trim();

  if (!candidate) {
    return "";
  }

  return path.isAbsolute(candidate)
    ? candidate
    : path.resolve(workspaceRoot, candidate);
};

const resolvedDocumentsPath = resolveWorkspacePath(
  process.env.WAREHOUSE_DOCUMENTS_PATH,
  path.resolve(defaultDataPath, "documents"),
);
const resolvedTicketAttachmentsPath = resolveWorkspacePath(
  process.env.WAREHOUSE_TICKET_ATTACHMENTS_PATH,
  path.resolve(defaultDataPath, "ticket-attachments"),
);

const exchangeEnvironment = process.env.EXCHANGE_ENVIRONMENT ?? "production";
if (!["test", "production"].includes(exchangeEnvironment))
  throw new Error("EXCHANGE_ENVIRONMENT must be test or production");
export const config = {
  uploadPolicies: createUploadPolicies(process.env),
  exchangeEnvironment,
  host: process.env.API_HOST ?? "0.0.0.0",
  port: toNumber(process.env.API_PORT, 3001),
  databaseUrl: process.env.DATABASE_URL ?? "",
  redisUrl: process.env.REDIS_URL ?? "",
  redisCliBin: process.env.REDIS_CLI_BIN ?? "redis-cli",
  documentStoragePath: resolvedDocumentsPath,
  ticketAttachmentStoragePath: resolvedTicketAttachmentsPath,
  fileStorageDriver: process.env.FILE_STORAGE_DRIVER ?? "local",
  fileScanDriver: process.env.FILE_SCAN_DRIVER ?? "off",
  clamavHost: process.env.CLAMAV_HOST ?? "127.0.0.1",
  clamavPort: toNumber(process.env.CLAMAV_PORT,3310),
  fileScanTimeoutMs: toNumber(process.env.FILE_SCAN_TIMEOUT_MS,30000),
  fileScanMaxBytes: toNumber(process.env.FILE_SCAN_MAX_BYTES,100*1024*1024),
  s3Endpoint: process.env.S3_ENDPOINT ?? "",
  s3Region: process.env.S3_REGION ?? "ru-central1",
  s3Bucket: process.env.S3_BUCKET ?? "warehouse-platform",
  s3AccessKeyId:
    process.env.S3_ACCESS_KEY_ID ?? process.env.AWS_ACCESS_KEY_ID ?? "",
  s3SecretAccessKey:
    process.env.S3_SECRET_ACCESS_KEY ?? process.env.AWS_SECRET_ACCESS_KEY ?? "",
  s3ForcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
  jwtSecret: process.env.JWT_ACCESS_SECRET ?? "",
  authAllowedOrigins: toList(process.env.AUTH_ALLOWED_ORIGINS ?? ""),
  authTrustedProxyCidrs: toList(process.env.AUTH_TRUSTED_PROXY_CIDRS ?? "127.0.0.0/8,::1/128"),
  tenantOtpCode: process.env.TENANT_OTP_CODE ?? null,
  tenantOtpTtlMs: toNumber(process.env.TENANT_OTP_TTL_MS, 5 * 60 * 1000),
  tenantOtpMaxAttempts: toNumber(process.env.TENANT_OTP_MAX_ATTEMPTS, 5),
  passwordResetTtlMs: toNumber(
    process.env.PASSWORD_RESET_TTL_MS,
    10 * 60 * 1000,
  ),
  mfaChallengeTtlMs: toNumber(process.env.MFA_CHALLENGE_TTL_MS, 5 * 60 * 1000),
  totpIssuer: (process.env.TOTP_ISSUER ?? "bytrix").replace(
    /^(?:склад контур|sklad kontur)$/iu, "bytrix",
  ),
  otpDeliveryChannels: toList(
    process.env.OTP_DELIVERY_CHANNELS ?? "telegram,vk",
  ),
  smscApiKey: process.env.SMSC_API_KEY?.trim() ?? "",
  smscSender: process.env.SMSC_SENDER?.trim() ?? "",
  smsDailyLimit: Number(process.env.SMS_DAILY_LIMIT ?? 30),
  smsKazakhstan: process.env.SMS_KAZAKHSTAN === "true",
  allowOtpWithoutDelivery: process.env.ALLOW_OTP_WITHOUT_DELIVERY === "true",
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN ?? "",
  telegramOtpChatIds: toJsonObject(process.env.TELEGRAM_OTP_CHAT_IDS_JSON),
  telegramBotUrl:
    process.env.TENANT_TELEGRAM_BOT_URL ?? "https://t.me/warehousecontourbot",
  telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET ?? "",
  vkGroupId: process.env.VK_GROUP_ID ?? "",
  vkGroupToken: process.env.VK_GROUP_TOKEN ?? "",
  vkApiVersion: process.env.VK_API_VERSION ?? "5.199",
  vkOtpUserIds: toJsonObject(process.env.VK_OTP_USER_IDS_JSON),
  vkBotUrl: process.env.TENANT_VK_BOT_URL ?? "https://vk.com/club239116063",
  vkConfirmationCode: process.env.VK_CONFIRMATION_CODE ?? "",
  vkWebhookSecret: process.env.VK_WEBHOOK_SECRET ?? "",
  whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN ?? "",
  whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
  whatsappBotUrl: process.env.TENANT_WHATSAPP_BOT_URL ?? "",
  whatsappOtpTemplateName: process.env.WHATSAPP_OTP_TEMPLATE_NAME ?? "",
  whatsappOtpTemplateLanguage:
    process.env.WHATSAPP_OTP_TEMPLATE_LANGUAGE ?? "ru",
  smtpHost: process.env.SMTP_HOST ?? "",
  smtpPort: toNumber(process.env.SMTP_PORT, 587),
  smtpSecure: process.env.SMTP_SECURE === "true",
  smtpUser: process.env.SMTP_USER ?? "",
  smtpPassword: process.env.SMTP_PASSWORD ?? "",
  smtpFrom: (process.env.SMTP_FROM ?? "bytrix <noreply@skladkontur.ru>").replace(
    /^"?(?:склад контур|sklad kontur)"?(?=\s*<)/iu, "bytrix",
  ),
  notificationChannels: toList(
    process.env.NOTIFICATION_CHANNELS ?? "in_app,email",
  ),
};

if (!["local", "s3"].includes(config.fileStorageDriver))
  throw new Error("FILE_STORAGE_DRIVER must be local or s3");
if (process.env.NODE_ENV === "production") {
  if (!config.databaseUrl) throw new Error("Production requires DATABASE_URL");
  if (!process.env.JWT_ACCESS_SECRET || config.jwtSecret.length < 32)
    throw new Error(
      "Production requires a unique JWT_ACCESS_SECRET of at least 32 characters",
    );
  if (config.tenantOtpCode || config.allowOtpWithoutDelivery)
    throw new Error("Production forbids fixed OTP and OTP without delivery");
}
