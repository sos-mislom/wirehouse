import { isNativeApp } from "./native";

type BackHandler = () => boolean;
const handlers = new Map<symbol, { priority: number; handle: BackHandler }>();

/** A mounted screen may consume Back before the shared route history. */
export function registerNativeBackHandler(handle: BackHandler, priority = 0) {
  const key = Symbol("native-back");
  handlers.set(key, { priority, handle });
  return () => {
    handlers.delete(key);
  };
}

export function handleNativeBack() {
  // Use exactly the same close/dirty/busy handling as the keyboard. The
  // topmost SidePanel consumes Escape even when it refuses to discard a draft.
  const escape = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  document.dispatchEvent(escape);
  if (escape.defaultPrevented) return true;
  for (const { handle } of [...handlers.values()].sort(
    (a, b) => b.priority - a.priority,
  )) {
    if (handle()) return true;
  }
  return false;
}

let installed = false;
export async function installNativeBackHandler() {
  const capacitor = (
    globalThis as {
      Capacitor?: {
        getPlatform?: () => string;
        isPluginAvailable?: (name: string) => boolean;
      };
    }
  ).Capacitor;
  if (
    installed ||
    !isNativeApp ||
    capacitor?.getPlatform?.() !== "android" ||
    !capacitor.isPluginAvailable?.("App")
  )
    return;
  installed = true;
  try {
    const { App } = await import("@capacitor/app");
    await App.addListener("backButton", () => {
      // Android hides its IME before delivering this event. At the workspace
      // root background the activity; do not destroy its pending operations.
      if (!handleNativeBack()) void App.minimizeApp().catch(() => undefined);
    });
  } catch {
    installed = false;
  }
}
