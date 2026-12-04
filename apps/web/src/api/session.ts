import { sessionFingerprint } from "./session-fingerprint";
import { runtimeApiBase } from "./base";
import { ApiError } from "./read-errors";
import { errorCorrelation, newRequestTrace, wireApiPath } from "./request-trace";
import type { SessionUser } from "../shared/types";
import {
  readSecureSession,
  writeSecureSession,
  clearSecureSession,
  isSecureSessionAvailable,
  type StoredSession,
} from "../platform/secure-session";

export type AuthEnvelope = Omit<StoredSession, "refreshToken"> & {
  refreshToken?: string;
  csrfToken?: string;
  user: SessionUser;
};
type Envelope = AuthEnvelope;
type Access = Omit<StoredSession, "refreshToken"> & { user?: SessionUser };
type Change = { token: string; user?: SessionUser } | null;
const listeners = new Set<(change: Change) => void>();
const native = () =>
  Boolean(
    (
      globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }
    ).Capacitor?.isNativePlatform?.(),
  );
const pendingKey = "warehouse.auth.pending-rotation.v1",
  signedOutKey = "warehouse.auth.signed-out.v1",
  installationKey = "warehouse.auth.installation.v1";
let current: Access | null = null,
  nativeRefresh: string | undefined,
  csrfToken: string | undefined;
let authEpoch = 0;
let restoring: Promise<string | null> | undefined,
  rotating: Promise<string> | undefined,
  signingOut: Promise<void> | undefined;
let nativeOperation: Promise<void> = Promise.resolve();
const superseded = () =>
  new ApiError("Вход изменился", 409, "AUTH_OPERATION_SUPERSEDED");
function withNativeStore<T>(operation: () => Promise<T>): Promise<T> {
  const result = nativeOperation.then(operation);
  nativeOperation = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
export async function waitForAuthenticationIdle() {
  await Promise.allSettled([signingOut, rotating].filter(Boolean));
}
const localRead = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const localWrite = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
};
const publish = (change: Change) =>
  listeners.forEach((listener) => listener(change));
export function onSessionChange(listener: (change: Change) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function accessIdentity(token: string) {
  try {
    const raw = token.split(".")[1];
    const value = JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/")));
    if (
      value.type !== "access" ||
      value.aud !== "warehouse-api" ||
      typeof value.sub !== "string" ||
      typeof value.sid !== "string" ||
      !Number.isFinite(value.iat) ||
      !Number.isFinite(value.exp) ||
      value.exp - value.iat > 900
    )
      return null;
    return {
      userId: value.sub as string,
      sessionId: value.sid as string,
      expiresAt: new Date(value.exp * 1000).toISOString(),
    };
  } catch {
    return null;
  }
}
export const getAccessToken = () => current?.token ?? null;
export function adoptAccessToken(token: string) {
  const identity = accessIdentity(token);
  if (identity) {
    if (
      current?.sessionId === identity.sessionId &&
      Date.parse(current.expiresAt) > Date.parse(identity.expiresAt)
    )
      return;
    current = { ...current, ...identity, token };
  }
}
export function authClientDescriptor() {
  if (native() && !isSecureSessionAvailable())
    throw new ApiError(
      "Обновите приложение для защищённого входа",
      0,
      "SECURE_STORE_UNAVAILABLE",
    );
  let deviceId = localRead(installationKey);
  if (!deviceId || !/^[0-9a-f-]{36}$/i.test(deviceId)) {
    deviceId = crypto.randomUUID();
    localWrite(installationKey, deviceId);
  }
  return {
    transport: native() ? ("native" as const) : ("web" as const),
    deviceId,
    deviceLabel: native() ? "Мобильное приложение" : "Браузер",
  };
}
export async function signInDevice() {
  const client = authClientDescriptor();
  return { ...client, fingerprint: await sessionFingerprint(client.deviceId) };
}
async function authFetch<T>(
  path: string,
  { body, token }: { body?: unknown; token?: string } = {},
): Promise<T> {
  let response: Response;
  const traceId = newRequestTrace();
  try {
    response = await fetch(`${runtimeApiBase}${wireApiPath(path)}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: native() ? "omit" : "include",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "X-Trace-ID": traceId,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(!native() && csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new ApiError(
      "Нет связи с сервером. Повторите после подключения.",
      0,
      "NETWORK_ERROR",
      [], undefined, { traceId },
    );
  }
  const value = await response.json().catch(() => null);
  if (!response.ok)
    throw new ApiError(
      value?.error ?? "Не удалось обновить вход",
      response.status,
      value?.code ?? "AUTH_FAILED",
      [], undefined, errorCorrelation(response, value),
    );
  if (!value)
    throw new ApiError(
      "Сервер вернул некорректный ответ",
      0,
      "INVALID_RESPONSE",
      [], undefined, { traceId, ...errorCorrelation(response) },
    );
  return value as T;
}
export async function acceptAuthentication(value: Envelope) {
  const identity = accessIdentity(value.token);
  if (
    !identity ||
    identity.sessionId !== value.sessionId ||
    identity.userId !== value.userId ||
    value.user?.id !== value.userId
  )
    throw new ApiError(
      "Не удалось подтвердить вход",
      0,
      "INVALID_AUTH_RESPONSE",
    );
  const epoch = ++authEpoch;
  if (native()) {
    if (!value.refreshToken)
      throw new ApiError(
        "Обновите приложение для защищённого входа",
        0,
        "INVALID_AUTH_RESPONSE",
      );
    const refreshToken = value.refreshToken;
    await withNativeStore(async () => {
      if (epoch !== authEpoch) throw superseded();
      await writeSecureSession({
        token: value.token,
        refreshToken,
        sessionId: value.sessionId,
        userId: value.userId,
        expiresAt: identity.expiresAt,
      });
    });
  } else {
    if (value.refreshToken)
      throw new ApiError(
        "Неверный способ сохранения входа",
        0,
        "AUTH_TRANSPORT_MISMATCH",
      );
    csrfToken = value.csrfToken;
  }
  if (epoch !== authEpoch) throw superseded();
  if (native()) nativeRefresh = value.refreshToken;
  current = {
    token: value.token,
    sessionId: value.sessionId,
    userId: value.userId,
    expiresAt: identity.expiresAt,
    user: value.user,
  };
  localWrite(signedOutKey, null);
  localWrite(pendingKey, null);
  publish({ token: value.token, user: value.user });
  return value.token;
}
export async function clearAuthentication({ signedOut = false } = {}) {
  authEpoch++;
  current = null;
  nativeRefresh = undefined;
  csrfToken = undefined;
  if (signedOut) localWrite(signedOutKey, "true");
  localWrite(pendingKey, null);
  publish(null);
  if (native() && isSecureSessionAvailable())
    await withNativeStore(clearSecureSession);
}
async function csrfReference() {
  const result = await authFetch<{
    csrfToken: string;
    sessionId: string;
    userId: string;
  }>("/api/auth/csrf");
  csrfToken = result.csrfToken;
  return result;
}
function rotationId(sessionId: string) {
  let pending: {
    sessionId: string;
    rotationId: string;
    startedAt: number;
  } | null = null;
  try {
    pending = JSON.parse(localRead(pendingKey) ?? "null");
  } catch {}
  if (
    pending?.sessionId === sessionId &&
    Date.now() - pending.startedAt < 60000
  )
    return pending.rotationId;
  const id = crypto.randomUUID();
  localWrite(
    pendingKey,
    JSON.stringify({ sessionId, rotationId: id, startedAt: Date.now() }),
  );
  return id;
}
export function refreshAuthentication(): Promise<string> {
  if (rotating) return rotating;
  const started = authEpoch;
  const previous = current;
  const perform = async () => {
    if (started !== authEpoch) throw superseded();
    const reference = native() ? current : await csrfReference();
    if (started !== authEpoch) throw superseded();
    if (!reference || (native() && !nativeRefresh))
      throw new ApiError("Войдите в аккаунт заново", 401, "REFRESH_REQUIRED");
    if (
      previous &&
      (reference.sessionId !== previous.sessionId ||
        reference.userId !== previous.userId)
    )
      throw new ApiError(
        "Аккаунт изменился. Войдите заново.",
        401,
        "SESSION_CHANGED",
      );
    const request = {
      rotationId: rotationId(reference.sessionId),
      fingerprint: await sessionFingerprint(authClientDescriptor().deviceId),
      ...(native() ? { refreshToken: nativeRefresh } : {}),
    };
    if (started !== authEpoch) throw superseded();
    const result = await authFetch<Envelope>("/api/auth/refresh", {
      body: request,
    });
    if (started !== authEpoch) throw superseded();
    if (previous && current && previous.sessionId !== current.sessionId)
      throw new ApiError("Аккаунт изменился", 401, "SESSION_CHANGED");
    return acceptAuthentication(result);
  };
  const locks = navigator.locks;
  rotating = (async () =>
    locks && !native()
      ? await locks.request("warehouse-auth-refresh", perform)
      : await perform())()
    .catch(async (error) => {
      if (
        authEpoch === started &&
        [401, 403].includes((error as { status?: number }).status ?? 0)
      )
        await clearAuthentication();
      throw error;
    })
    .finally(() => {
      rotating = undefined;
    });
  return rotating!;
}
export function restoreAuthentication(): Promise<string | null> {
  if (restoring) return restoring;
  restoring = (async () => {
    const started = authEpoch;
    if (localRead(signedOutKey) === "true") return null;
    if (native()) {
      if (!isSecureSessionAvailable()) return null;
      const stored = await withNativeStore(readSecureSession);
      if (started !== authEpoch) throw superseded();
      if (!stored) return null;
      const identity = accessIdentity(stored.token);
      if (
        !identity ||
        identity.userId !== stored.userId ||
        identity.sessionId !== stored.sessionId
      )
        throw new ApiError(
          "Войдите в аккаунт заново",
          401,
          "INVALID_AUTH_RESPONSE",
        );
      current = {
        token: stored.token,
        sessionId: stored.sessionId,
        userId: stored.userId,
        expiresAt: identity.expiresAt,
      };
      nativeRefresh = stored.refreshToken;
      if (Date.parse(identity.expiresAt) > Date.now() + 30000)
        return stored.token;
    } else if (current && Date.parse(current.expiresAt) > Date.now() + 30000)
      return current.token;
    try {
      return await refreshAuthentication();
    } catch (error) {
      if ((error as { status?: number }).status === 0 && native())
        return current?.token ?? null;
      if ([401, 403].includes((error as { status?: number }).status ?? 0))
        return null;
      throw error;
    }
  })().finally(() => {
    restoring = undefined;
  });
  return restoring;
}
export async function resolveAccessToken(
  token: string | undefined,
  force = false,
) {
  if (!token || !current) return token;
  const identity = accessIdentity(token);
  if (
    !identity ||
    identity.userId !== current.userId ||
    identity.sessionId !== current.sessionId
  )
    return token;
  if (force && token !== current.token) return current.token;
  if (force || Date.parse(current.expiresAt) <= Date.now() + 30000)
    return refreshAuthentication();
  return current.token;
}
export function signOutAuthentication(token?: string): Promise<void> {
  if (signingOut) return signingOut;
  const access = token ?? getAccessToken() ?? undefined,
    refresh = nativeRefresh;
  const clearing = clearAuthentication({ signedOut: true });
  signingOut = (async () => {
    try {
      if (!native()) await csrfReference();
      await authFetch("/api/auth/logout", {
        token: access,
        body: native() ? { refreshToken: refresh } : {},
      });
    } catch {
      /* Explicit sign-out also works offline; no pending login adopts its response. */
    } finally {
      await clearing;
    }
  })().finally(() => {
    signingOut = undefined;
  });
  return signingOut;
}
