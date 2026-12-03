export function diagnosticPlatform(): "android" | "ios" | "windows" | "web" {
  const host = globalThis as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
    desktopShell?: { channel?: string };
  };
  if (host.Capacitor?.isNativePlatform?.()) {
    const value = host.Capacitor.getPlatform?.();
    if (value === "android" || value === "ios") return value;
  }
  return host.desktopShell?.channel === "windows" ? "windows" : "web";
}

export function ticketSourceForClient() {
  const platform = diagnosticPlatform();
  return platform === "windows" ? "desktop" : platform;
}
