import { isSecureSessionAvailable } from "./secure-session";

export type RecordIdentity = { owner: string; sessionId: string };
export type RecordContext = {
  scope: "cache" | "outbox";
  owner: string;
  sessionId?: string;
  key: string;
};
type RecordPlugin = {
  seal(input: RecordContext & { data: string }): Promise<{ sealed: string }>;
  unseal(input: RecordContext & { sealed: string }): Promise<{ data: string }>;
};
let plugin: RecordPlugin | undefined;
export const isNativeRecordRuntime = () =>
  (
    globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }
  ).Capacitor?.isNativePlatform?.() === true;

export function recordError(code: string) {
  return Object.assign(
    new Error(
      "Не удалось сохранить данные на устройстве. Обновите приложение и повторите попытку.",
    ),
    { code },
  );
}
export function recordIdentity(token: string): RecordIdentity {
  try {
    const claims = JSON.parse(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    if (
      claims.type === "access" &&
      claims.aud === "warehouse-api" &&
      typeof claims.sub === "string" &&
      claims.sub.length > 0 &&
      claims.sub.length <= 200 &&
      typeof claims.sid === "string" &&
      claims.sid.length > 0 &&
      claims.sid.length <= 200
    )
      return { owner: claims.sub, sessionId: claims.sid };
  } catch {
    /* Native storage never falls back to a raw token fingerprint. */
  }
  throw recordError("SECURE_RECORD_IDENTITY_REQUIRED");
}
export async function opaqueRecordKey(value: string): Promise<string> {
  const data = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(data), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
async function useRecordPlugin<T>(use: (value: RecordPlugin) => Promise<T>) {
  if (!isNativeRecordRuntime() || !isSecureSessionAvailable())
    throw recordError("SECURE_STORE_UNAVAILABLE");
  const { registerPlugin } = await import("@capacitor/core");
  plugin ??= registerPlugin<RecordPlugin>("WarehouseSecureSession");
  return use(plugin);
}
export async function sealRecord(context: RecordContext, data: string) {
  if (data.length > 32 * 1024 * 1024)
    throw recordError("SECURE_RECORD_TOO_LARGE");
  const result = await useRecordPlugin((plugin) =>
    plugin.seal({ ...context, data }),
  );
  if (typeof result.sealed !== "string" || !result.sealed)
    throw recordError("SECURE_RECORD_SEAL_FAILED");
  return result.sealed;
}
export async function unsealRecord(context: RecordContext, sealed: string) {
  const result = await useRecordPlugin((plugin) =>
    plugin.unseal({ ...context, sealed }),
  );
  if (typeof result.data !== "string")
    throw recordError("SECURE_RECORD_CORRUPT");
  return result.data;
}
