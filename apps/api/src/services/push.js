import crypto from "node:crypto";
import fs from "node:fs";
import http2 from "node:http2";

// Push notifications to the mobile app: Firebase Cloud Messaging HTTP v1 for
// Android and APNs (HTTP/2, token authentication) for iOS. Both are optional:
// without credentials the platform is simply skipped. Credentials belong to the
// customer's Firebase project and Apple developer account.

const base64url = (value) =>
  Buffer.from(typeof value === "string" ? value : JSON.stringify(value))
    .toString("base64")
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

const readSecret = (inline, file) =>
  inline || (file ? fs.readFileSync(file, "utf8") : "");

const lockScreenTitles = new Map([
  ["ticket_created", "Новая заявка"],
  ["ticket_updated", "Обновлена заявка"],
  ["ticket_comment_added", "Новое сообщение"],
  ["reading_submitted", "Новое показание"],
  ["reading_accepted", "Показание принято"],
  ["reading_rejected", "Показание отклонено"],
  ["statement_updated", "Обновлён лицевой счёт"],
  ["document_added", "Новый документ"],
  ['announcement_published','Новое объявление'],
]);

// The authenticated inbox retains the full notification. Providers and lock
// screens receive only fixed copy and an opaque reference understood by the
// app's existing ticket loader, which checks access again on opening.
export function privatePushMessage(data = {}) {
  const knownType = lockScreenTitles.has(data?.type);
  const type = knownType ? data.type : "notification";
  const reference = { type };
  if (
    knownType &&
    data.entityType ===
      (type.startsWith("reading_")
        ? "reading_submission"
        : type === "statement_updated"
          ? "account_statement"
          : type === "document_added"
            ? "document"
            : type==='announcement_published' ? 'announcement' : "ticket") &&
    typeof data.entityId === "string" &&
    /^[a-zA-Z0-9-]{1,100}$/.test(data.entityId)
  ) {
    reference.entityType = data.entityType;
    reference.entityId = data.entityId;
  }
  return {
    title: lockScreenTitles.get(type) ?? "Новое уведомление",
    body: "Откройте приложение, чтобы посмотреть подробности.",
    // Never copy free-form input, titles, messages, URLs or nested metadata.
    data: reference,
  };
}

export function readPushConfig(env = process.env) {
  const serviceAccount = readSecret(
    env.FCM_SERVICE_ACCOUNT_JSON,
    env.FCM_SERVICE_ACCOUNT_FILE,
  );
  const fcm = serviceAccount ? JSON.parse(serviceAccount) : null;
  if (fcm && (!fcm.project_id || !fcm.client_email || !fcm.private_key))
    throw new Error(
      "FCM service account must contain project_id, client_email and private_key",
    );
  const apnsKey = readSecret(env.APNS_PRIVATE_KEY, env.APNS_PRIVATE_KEY_FILE);
  const apns =
    apnsKey || env.APNS_KEY_ID || env.APNS_TEAM_ID
      ? {
          key: apnsKey,
          keyId: env.APNS_KEY_ID ?? "",
          teamId: env.APNS_TEAM_ID ?? "",
          topic: env.APNS_BUNDLE_ID || "ru.skladkontur.app",
          origin:
            env.APNS_ORIGIN ||
            (env.APNS_ENVIRONMENT === "sandbox"
              ? "https://api.sandbox.push.apple.com"
              : "https://api.push.apple.com"),
        }
      : null;
  if (apns && (!apns.key || !apns.keyId || !apns.teamId))
    throw new Error(
      "APNs requires APNS_PRIVATE_KEY (or _FILE), APNS_KEY_ID and APNS_TEAM_ID",
    );
  return {
    fcm: fcm && {
      projectId: fcm.project_id,
      clientEmail: fcm.client_email,
      privateKey: fcm.private_key,
      tokenUri: fcm.token_uri || "https://oauth2.googleapis.com/token",
      tokenRequestUri: env.FCM_TOKEN_REQUEST_URI || fcm.token_uri || "https://oauth2.googleapis.com/token",
      origin: env.FCM_API_ORIGIN || "https://fcm.googleapis.com",
    },
    apns,
  };
}

export function createPushService({
  config,
  listDevices,
  isDeviceActive = async () => false,
  deleteDevices,
  fetch = globalThis.fetch,
  log = console,
}) {
  let fcmAccess = { token: "", expires: 0 };
  let apnsJwt = { token: "", issued: 0 };
  let apnsSession;

  async function fcmToken() {
    if (fcmAccess.expires > Date.now() + 60_000) return fcmAccess.token;
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({
      iss: config.fcm.clientEmail,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: config.fcm.tokenUri,
      iat: now,
      exp: now + 3600,
    })}`;
    const signature = crypto
      .sign("RSA-SHA256", Buffer.from(unsigned), config.fcm.privateKey)
      .toString("base64url");
    const response = await fetch(config.fcm.tokenRequestUri || config.fcm.tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${unsigned}.${signature}`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json();
    if (!response.ok || !body.access_token)
      throw Object.assign(new Error("FCM authorization failed"), {
        notificationCode: `FCM_AUTH_HTTP_${response.status}`,
      });
    fcmAccess = {
      token: body.access_token,
      expires: Date.now() + Number(body.expires_in ?? 3600) * 1000,
    };
    return fcmAccess.token;
  }

  // Returns true when the device token is permanently invalid.
  async function sendFcm(device, message) {
    if (!(await isDeviceActive(device))) return "session_inactive";
    const access = await fcmToken();
    if (!(await isDeviceActive(device))) return "session_inactive";
    const response = await fetch(
      `${config.fcm.origin}/v1/projects/${config.fcm.projectId}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${access}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token: device.token,
            notification: { title: message.title, body: message.body },
            data: message.data,
            android: { priority: "high" },
          },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (response.ok) return false;
    const body = await response.json().catch(() => ({}));
    const code = body.error?.details?.find((d) => d.errorCode)?.errorCode;
    if (code === "UNREGISTERED" || code === "INVALID_ARGUMENT") return true;
    throw Object.assign(new Error("FCM send failed"), {
      notificationCode: `FCM_HTTP_${response.status}`,
    });
  }

  function apnsToken() {
    // Apple accepts a provider token for up to an hour and rejects refreshes
    // more often than every 20 minutes.
    if (Date.now() - apnsJwt.issued < 40 * 60_000) return apnsJwt.token;
    const unsigned = `${base64url({ alg: "ES256", kid: config.apns.keyId })}.${base64url(
      { iss: config.apns.teamId, iat: Math.floor(Date.now() / 1000) },
    )}`;
    const signature = crypto
      .sign("sha256", Buffer.from(unsigned), {
        key: config.apns.key,
        dsaEncoding: "ieee-p1363",
      })
      .toString("base64url");
    apnsJwt = { token: `${unsigned}.${signature}`, issued: Date.now() };
    return apnsJwt.token;
  }

  function apnsConnection() {
    if (!apnsSession || apnsSession.closed || apnsSession.destroyed) {
      apnsSession = http2.connect(config.apns.origin);
      apnsSession.on("error", () => apnsSession?.destroy());
      apnsSession.unref();
    }
    return apnsSession;
  }

  async function sendApns(device, message) {
    if (!(await isDeviceActive(device))) return "session_inactive";
    return new Promise((resolve, reject) => {
      const request = apnsConnection().request({
        ":method": "POST",
        ":path": `/3/device/${device.token}`,
        authorization: `bearer ${apnsToken()}`,
        "apns-topic": config.apns.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "content-type": "application/json",
      });
      request.setTimeout(10_000, () =>
        request.close(http2.constants.NGHTTP2_CANCEL),
      );
      let status = 0;
      let body = "";
      request.on("response", (headers) => (status = headers[":status"]));
      request.setEncoding("utf8");
      request.on("data", (chunk) => (body += chunk));
      request.on("error", reject);
      request.on("end", () => {
        if (status === 200) return resolve(false);
        const reason = (() => {
          try {
            return JSON.parse(body).reason;
          } catch {
            return "";
          }
        })();
        if (
          status === 410 ||
          ["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic"].includes(
            reason,
          )
        )
          return resolve(true);
        if (status === 0)
          return reject(new Error("APNs request was cancelled"));
        reject(
          Object.assign(new Error("APNs send failed"), {
            notificationCode: `APNS_HTTP_${status}`,
          }),
        );
      });
      request.end(
        JSON.stringify({
          aps: {
            alert: { title: message.title, body: message.body },
            sound: "default",
          },
          ...message.data,
        }),
      );
    });
  }

  const enabled = Boolean(config.fcm || config.apns);

  // Delivers one notification to every registered device of the recipients.
  // Failures are logged and never affect the business operation.
  async function send({ userIds, data = {}, report = false }) {
    if (!enabled || !userIds.length)
      return { sent: 0, removed: 0, ...(report ? { results: [] } : {}) };
    const devices = await listDevices(userIds);
    const message = privatePushMessage(data);
    const invalid = [];
    let sent = 0;
    const results = [];
    await Promise.all(
      devices.map(async (device) => {
        const sender =
          device.platform === "android" && config.fcm
            ? sendFcm
            : device.platform === "ios" && config.apns
              ? sendApns
              : null;
        const provider = device.platform === "android" ? "fcm" : "apns";
        if (!sender) {
          results.push({
            provider,
            status: "skipped",
            code: "PROVIDER_UNAVAILABLE",
          });
          return;
        }
        try {
          const outcome = await sender(device, message);
          if (outcome === "session_inactive") {
            results.push({
              provider,
              status: "skipped",
              code: "SESSION_INACTIVE",
            });
          } else if (outcome) {
            invalid.push(device.token);
            results.push({
              provider,
              status: "skipped",
              code: "DEVICE_UNREGISTERED",
            });
          } else {
            sent++;
            results.push({ provider, status: "accepted" });
          }
        } catch (error) {
          const code = /^(FCM|APNS)_(AUTH_)?HTTP_\d{3}$/.test(
            error.notificationCode ?? "",
          )
            ? error.notificationCode
            : "TRANSPORT_OUTCOME_UNKNOWN";
          results.push({
            provider,
            status: code === "TRANSPORT_OUTCOME_UNKNOWN" ? "unknown" : "failed",
            code,
          });
          log.error("Push delivery failed", {
            platform: device.platform,
            code,
          });
        }
      }),
    );
    if (invalid.length) await deleteDevices(invalid);
    return { sent, removed: invalid.length, ...(report ? { results } : {}) };
  }

  return {
    enabled,
    send,
    close: () => apnsSession?.close(),
  };
}
