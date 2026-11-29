export type StoredSession = {
  token: string;
  refreshToken: string;
  sessionId: string;
  userId: string;
  expiresAt: string;
};
type SecurePlugin = {
  read(): Promise<{ session: StoredSession | null }>;
  write(input: { session: StoredSession }): Promise<void>;
  clear(): Promise<void>;
};
let nativePlugin: SecurePlugin | undefined;
const fields = [
  "token",
  "refreshToken",
  "sessionId",
  "userId",
  "expiresAt",
] as const;
const capacitor = () =>
  (
    globalThis as {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        isPluginAvailable?: (name: string) => boolean;
      };
    }
  ).Capacitor;
export function isSecureSessionAvailable(): boolean {
  return (
    capacitor()?.isNativePlatform?.() === true &&
    capacitor()?.isPluginAvailable?.("WarehouseSecureSession") === true
  );
}
function failure(code: string) {
  return Object.assign(
    new Error(
      "Не удалось открыть защищённое хранилище. Обновите приложение и повторите вход",
    ),
    { code },
  );
}
function validate(value: unknown): StoredSession {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw failure("SECURE_SESSION_INVALID");
  const session = value as Record<string, unknown>;
  if (
    Object.keys(session).length !== fields.length ||
    fields.some(
      (field) =>
        typeof session[field] !== "string" ||
        !session[field] ||
        (session[field] as string).length > 16384,
    ) ||
    !Number.isFinite(Date.parse(session.expiresAt as string))
  )
    throw failure("SECURE_SESSION_INVALID");
  return Object.fromEntries(
    fields.map((field) => [field, session[field]]),
  ) as StoredSession;
}
// Never resolve a plugin proxy as a Promise value: Capacitor proxies are thenable.
async function useSecurePlugin<T>(
  operation: (plugin: SecurePlugin) => Promise<T>,
): Promise<T> {
  if (!isSecureSessionAvailable()) throw failure("SECURE_STORE_UNAVAILABLE");
  const { registerPlugin } = await import("@capacitor/core");
  nativePlugin ??= registerPlugin<SecurePlugin>("WarehouseSecureSession");
  return operation(nativePlugin);
}
export async function readSecureSession(): Promise<StoredSession | null> {
  return useSecurePlugin(async (plugin) => {
    const result = await plugin.read();
    if (result.session === null) return null;
    return validate(result.session);
  });
}
export async function writeSecureSession(
  session: StoredSession,
): Promise<void> {
  const snapshot = validate(session);
  await useSecurePlugin((plugin) => plugin.write({ session: snapshot }));
}
export async function clearSecureSession(): Promise<void> {
  await useSecurePlugin((plugin) => plugin.clear());
}
