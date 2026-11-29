import { TOKEN_KEY } from "../shared/navigation";
import { wipeSavedResponses } from "./offline-cache";
import {
  adoptAccessToken,
  clearAuthentication,
  getAccessToken,
  restoreAuthentication,
} from "../api/session";

// The Capacitor native runtime injects window.Capacitor before the page loads.
// Reading it directly keeps @capacitor/* out of the browser bundle: plugins are
// imported lazily and only inside the installed app.
export const isNativeApp =
  (
    globalThis as {
      Capacitor?: { isNativePlatform?: () => boolean };
    }
  ).Capacitor?.isNativePlatform?.() === true;

// Capacitor plugins are proxies that answer every property, including `then`,
// so a plugin must never be the resolved value of a promise.
const withPreferences = async <T>(
  use: (
    store: (typeof import("@capacitor/preferences"))["Preferences"],
  ) => Promise<T>,
) => use((await import("@capacitor/preferences")).Preferences);

// Legacy plaintext credentials are removed. Native credentials are restored
// only through the OS-protected, atomic session store; the web uses a cookie.
export async function restoreSessionToken() {
  const legacy = window.localStorage.getItem(TOKEN_KEY);
  window.localStorage.removeItem(TOKEN_KEY);
  // A current short-lived access token can seed memory, never a refresh token.
  if (legacy) adoptAccessToken(legacy);
  if (isNativeApp)
    await withPreferences((store) => store.remove({ key: TOKEN_KEY })).catch(
      () => undefined,
    );
  if (isNativeApp && !getAccessToken()) await restoreAuthentication();
}

export function storeSessionToken(token: string) {
  adoptAccessToken(token);
}

export function clearSessionToken() {
  wipeSavedResponses();
  window.localStorage.removeItem(TOKEN_KEY);
  void clearAuthentication().catch(() => undefined);
  if (isNativeApp)
    void withPreferences((store) => store.remove({ key: TOKEN_KEY })).catch(
      () => undefined,
    );
}

const previewableType =
  /^(application\/pdf|image\/(png|jpeg|gif|webp)|audio\/[\w.+-]+|video\/[\w.+-]+)$/;

const blobToBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

// WebViews ignore <a download> and blob: links. In the app the file is written
// to the cache and handed to the system share sheet (open in a viewer, save to
// Files, send to a messenger). The browser keeps its usual download/preview.
export async function deliverFile(
  blob: Blob,
  fileName: string,
  { preferPreview = false }: { preferPreview?: boolean } = {},
) {
  if (!isNativeApp) {
    const url = URL.createObjectURL(blob);
    if (preferPreview && previewableType.test(blob.type)) {
      window.open(url, "_blank", "noopener,noreferrer");
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    return;
  }
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  const safeName =
    fileName.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim() || "document";
  await Filesystem.rmdir({
    path: "shared-files",
    directory: Directory.Cache,
    recursive: true,
  }).catch(() => undefined);
  // A folder per file keeps the original name visible to the receiving app.
  const { uri } = await Filesystem.writeFile({
    path: `shared-files/${Date.now()}/${safeName}`,
    data: await blobToBase64(blob),
    directory: Directory.Cache,
    recursive: true,
  });
  try {
    await Share.share({ title: safeName, files: [uri] });
  } catch (error) {
    if (!/cancel/i.test(error instanceof Error ? error.message : String(error)))
      throw error;
  }
}
