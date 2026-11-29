import { useEffect } from "react";
import {
  accessIdentity,
  getAccessToken,
  onSessionChange,
} from "../api/session";
import { runtimeApiBase } from "../api/base";
import { wireApiPath } from "../api/request-trace";
import {
  createClientDiagnosticReporter,
  type DiagnosticKind,
  type DiagnosticPlatform,
} from "./client-diagnostic-lifecycle";

let active: ReturnType<typeof createClientDiagnosticReporter> | undefined;
// Asynchronous operations supply their initiating identity, so an old request
// cannot attribute a failure to a different person who just signed in.
export function reportClientDiagnostic(
  kind: DiagnosticKind,
  origin?: { userId: string; sessionId: string } | null,
) {
  active?.report(kind, origin);
}
export function diagnosticPlatform(): DiagnosticPlatform {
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
export function useClientDiagnostics(token: string | undefined) {
  const identity = token ? accessIdentity(token) : null;
  const scope = identity ? `${identity.userId}:${identity.sessionId}` : "";
  useEffect(() => {
    if (!identity) return;
    const reporter = createClientDiagnosticReporter({
      url: `${runtimeApiBase}${wireApiPath("/api/diagnostics")}`,
      identity,
      platform: diagnosticPlatform(),
      releaseVersion:
        import.meta.env.VITE_WAREHOUSE_RELEASE_VERSION ?? "unknown",
      session: () => {
        const token = getAccessToken(),
          current = token ? accessIdentity(token) : null;
        return token && current ? { ...current, token } : null;
      },
    });
    active?.dispose();
    active = reporter;
    const runtime = () => reporter.report("runtime");
    const rejection = () => reporter.report("unhandled_rejection");
    window.addEventListener("error", runtime);
    window.addEventListener("unhandledrejection", rejection);
    const stop = onSessionChange((change) => {
      const next = change ? accessIdentity(change.token) : null;
      if (
        !next ||
        next.userId !== identity.userId ||
        next.sessionId !== identity.sessionId
      )
        reporter.dispose();
    });
    return () => {
      reporter.dispose();
      if (active === reporter) active = undefined;
      stop();
      window.removeEventListener("error", runtime);
      window.removeEventListener("unhandledrejection", rejection);
    };
  }, [scope]);
}
