import type { ApiErrorDto } from "../../../../packages/contracts/src/requests.ts";
import { runtimeApiBase } from "./base";
import { accessIdentity, resolveAccessToken } from "./session";
import { uploadJson, type UploadProgress } from "./upload-transport";
import { reportClientDiagnostic } from "../platform/client-diagnostics";
import { serverConnection } from "../platform/server-connection";
import {
  ApiError,
  normalizeRequestError,
  validationMessage,
  withErrorCorrelation,
  READ_OFFLINE_MESSAGE,
} from "./read-errors";
import { errorCorrelation, newRequestTrace, wireApiPath } from "./request-trace";
import {
  isCacheablePath,
  markServerReachable,
  markShownFromCache,
  readSavedResponse,
  saveResponse,
} from "../platform/offline-cache";
import {
  QUEUED_MESSAGE,
  enqueueCommand,
  flushOutbox,
  hasPendingCommands,
  isQueueable,
} from "../platform/outbox";
export { ApiError } from "./read-errors";
export { runtimeApiBase } from "./base";
// File/photo reads share session renewal without interpreting their binary
// body or persisting it. Capabilities and third-party URLs use their own fetch.
export async function authenticatedFetch(path: string, token: string, options: RequestInit = {}) {
  if (!path.startsWith("/api/") || !["GET", "HEAD"].includes(options.method ?? "GET"))
    throw new ApiError("Недопустимый запрос файла", 0, "INVALID_FILE_REQUEST");
  let access = await resolveAccessToken(token);
  const traceId = newRequestTrace();
  const send = () => {
    const headers = new Headers(options.headers);
    headers.set("Authorization", `Bearer ${access}`);
    headers.set("X-Trace-ID", traceId);
    return fetch(`${runtimeApiBase}${wireApiPath(path)}`, { ...options, credentials: "omit", headers });
  };
  let response = await send();
  if (response.status === 401) {
    const renewed = await resolveAccessToken(token, true);
    if (renewed && renewed !== access) { access = renewed; response = await send(); }
  }
  return response;
}
// Commands whose outcome is unknown: the connection dropped or timed out
// before the server answered, so it may or may not have run. Sending the same
// command again within 15 minutes reuses its Idempotency-Key and the server
// returns the first result instead of running it twice (no duplicate photo,
// comment or status change after a retry on a weak connection).
const unsettledCommands = new Map<string, { key: string; at: number }>();
const unsettledForMs = 15 * 60 * 1000;

const commandFingerprint = (method: string, path: string, body: string) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < body.length; i++)
    hash = Math.imul(hash ^ body.charCodeAt(i), 0x01000193);
  return `${method} ${path} ${body.length}:${(hash >>> 0).toString(36)}`;
};

const newIdempotencyKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

function commandAttempt(method: string, path: string, body: string) {
  // Sign-in and code requests stay outside: a repeated code request must send
  // a new code rather than replay the first answer.
  if (method === "GET" || method === "HEAD" || path.startsWith("/api/auth/"))
    return null;
  const now = Date.now();
  for (const [id, entry] of unsettledCommands)
    if (now - entry.at > unsettledForMs) unsettledCommands.delete(id);
  const id = commandFingerprint(method, path, body);
  return { id, key: unsettledCommands.get(id)?.key ?? newIdempotencyKey() };
}

export async function apiRequest<T>(
  path: string,
  options: {
    token?: string;
    method?: string;
    body?: unknown;
    signal?: AbortSignal;
    onRevision?: (revision: string) => void;
    // Set by the offline queue when it resends a saved command.
    idempotencyKey?: string;
    fromOutbox?: boolean;
    onUploadProgress?: (progress: UploadProgress) => void;
  } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const traceId = newRequestTrace();
  const body =
    options.body === undefined ? undefined : JSON.stringify(options.body);
  const attempt = commandAttempt(method, path, body ?? "");
  if (attempt && options.idempotencyKey) attempt.key = options.idempotencyKey;
  const queue =
    attempt && options.token && !options.fromOutbox
      ? (reason: unknown, sendNow: boolean) =>
          queueCommand(
            { token: options.token!, method, path, body: options.body },
            attempt.key,
            reason,
            sendNow,
          )
      : null;
  // While earlier commands wait in the queue, a new one waits behind them so
  // a "submit" can never overtake the "start" it follows.
  if (
    queue &&
    isQueueable(method, path, options.body) &&
    (await hasPendingCommands(options.token))
  )
    await queue(null, true);
  try {
    let effectiveToken = await resolveAccessToken(options.token);
    const send = () => {
      const init: RequestInit = {
        method,
        credentials:
          path.startsWith("/api/auth/") &&
          !(
            globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }
          ).Capacitor?.isNativePlatform?.()
            ? "include"
            : "omit",
        headers: {
          Accept: "application/json",
          "X-Trace-ID": traceId,
          ...(options.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
          ...(effectiveToken
            ? { Authorization: `Bearer ${effectiveToken}` }
            : {}),
          ...(attempt ? { "Idempotency-Key": attempt.key } : {}),
        },
        body,
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(30000)])
          : AbortSignal.timeout(30000),
      };
      const url = `${runtimeApiBase}${wireApiPath(path)}`;
      return options.onUploadProgress
        ? uploadJson(url, init, options.onUploadProgress)
        : fetch(url, init);
    };
    let response = await send();
    if (
      response.status === 401 &&
      options.token &&
      !path.startsWith("/api/auth/")
    ) {
      const renewed = await resolveAccessToken(options.token, true);
      if (renewed && renewed !== effectiveToken) {
        effectiveToken = renewed;
        response = await send();
      }
    }
    // A Wi-Fi login page answers with HTML; the server itself has not replied.
    if (!response.headers.get("content-type")?.includes("application/json"))
      throw new ApiError(
        "Сервер вернул неожиданный ответ. Повторите запрос.",
        response.status,
        "INVALID_RESPONSE",
        [], undefined, { traceId, ...errorCorrelation(response) },
      );
    const payload = await response.json();
    serverConnection.http(options.token, true);
    markServerReachable();
    // The server answered, so the outcome is known; a new command gets a new key.
    if (attempt) unsettledCommands.delete(attempt.id);
    if (!response.ok) {
      const error = payload as ApiErrorDto;
      const details = validationMessage(error.fields);
      throw new ApiError(
        details || error.error || `Ошибка запроса (${response.status})`,
        response.status,
        error.code || "REQUEST_ERROR",
        error.fields,
        undefined, errorCorrelation(response, payload),
      );
    }
    if (method === "GET") {
      saveResponse(path, options.token, payload);
      const revision = response.headers.get("X-Workspace-Revision");
      if (revision) options.onRevision?.(revision);
    }
    return payload as T;
  } catch (error) {
    const failure = withErrorCorrelation(normalizeRequestError(error, options.signal), traceId);
    if (failure instanceof ApiError && ["NETWORK_ERROR", "REQUEST_TIMEOUT", "INVALID_RESPONSE"].includes(failure.code))
      serverConnection.http(options.token, false);
    if (
      attempt &&
      failure instanceof ApiError &&
      ["NETWORK_ERROR", "REQUEST_TIMEOUT", "INVALID_RESPONSE"].includes(
        failure.code,
      )
    )
      unsettledCommands.set(attempt.id, { key: attempt.key, at: Date.now() });
    if (
      queue &&
      failure instanceof ApiError &&
      ["NETWORK_ERROR", "REQUEST_TIMEOUT", "INVALID_RESPONSE"].includes(
        failure.code,
      ) &&
      isQueueable(method, path, options.body)
    )
      await queue(failure, false);
    // In the mobile app an unreachable server falls back to the last saved
    // copy of a read. Server answers (4xx/5xx) and cancellations still throw.
    if (
      method === "GET" &&
      failure instanceof ApiError &&
      ["NETWORK_ERROR", "REQUEST_TIMEOUT", "INVALID_RESPONSE"].includes(
        failure.code,
      ) &&
      isCacheablePath(path)
    ) {
      const saved = await readSavedResponse(path, options.token);
      if (saved) {
        markShownFromCache(saved.savedAt);
        return saved.payload as T;
      }
    }
    if (failure instanceof ApiError && ["NETWORK_ERROR", "REQUEST_TIMEOUT", "INVALID_RESPONSE"].includes(failure.code)
      && (typeof navigator === "undefined" || navigator.onLine !== false))
      reportClientDiagnostic("network_exhausted", options.token ? accessIdentity(options.token) : null);
    // Reads get their own wording, so a screen can tell «data not loaded»
    // (covered by the offline notice) from «your action was not saved».
    if (
      method === "GET" &&
      failure instanceof ApiError &&
      ["NETWORK_ERROR", "REQUEST_TIMEOUT"].includes(failure.code)
    )
    {
      // Keep a support reference line if the message carries one.
      const reference = failure.message.indexOf("\n");
      failure.message =
        READ_OFFLINE_MESSAGE +
        (reference >= 0 ? failure.message.slice(reference) : "");
    }
    throw failure;
  }
}

// Saves the command for later and reports it as queued; if the phone cannot
// store it, the original failure is reported instead.
async function queueCommand(
  command: { token: string; method: string; path: string; body: unknown },
  key: string,
  failure: unknown,
  sendNow: boolean,
): Promise<never> {
  try {
    // A network failure may have happened after commit. Preserve that exact
    // body forever; only a command queued before any send may advance CAS.
    await enqueueCommand({ ...command, key, dispatched: failure != null });
  } catch {
    throw (
      failure ??
      new ApiError(
        "Не удалось сохранить действие на телефоне. Повторите попытку.",
        0,
        "QUEUE_UNAVAILABLE",
      )
    );
  }
  if (sendNow) void sendQueuedCommands(command.token);
  throw new ApiError(QUEUED_MESSAGE, 0, "QUEUED_OFFLINE");
}

export function sendQueuedCommands(token: string) {
  return flushOutbox(token, (entry, body) =>
    apiRequest(entry.path, {
      method: entry.method,
      token,
      body,
      idempotencyKey: entry.key,
      fromOutbox: true,
    }),
  );
}
