import { useEffect, useRef } from "react";
import { operationsRouteKeys } from "./shared/operations-route";
import { registerNativeBackHandler } from "./platform/native-back";
export const initialRoute = Object.fromEntries(
  new URLSearchParams(window.location.hash.slice(1)),
);
export function useBrowserNavigation(
  route: Record<string, string>,
  restore: (value: Record<string, string>) => void,
  enabled: boolean,
  ownerId = "",
) {
  const last = useRef("");
  const restoring = useRef(false);
  const depth = useRef(0);
  const movingBack = useRef(false);
  const owner = useRef("");
  const currentRoute = useRef(route);
  currentRoute.current = route;
  const restoreRef = useRef(restore);
  restoreRef.current = restore;
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const serialized = window.location.hash.slice(1);
      movingBack.current = false;
      depth.current =
        event.state?.wirehouseOwner === owner.current &&
        Number.isSafeInteger(event.state?.wirehouseDepth)
          ? Math.max(0, event.state.wirehouseDepth)
          : 0;
      restoring.current =
        new URLSearchParams(currentRoute.current).toString() !== serialized;
      last.current = serialized;
      restoreRef.current(Object.fromEntries(new URLSearchParams(serialized)));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    if (!enabled) {
      owner.current = "";
      last.current = "";
      depth.current = 0;
      restoring.current = false;
      movingBack.current = false;
      return;
    }
    return registerNativeBackHandler(() => {
      if (movingBack.current) return true;
      if (depth.current > 0) {
        movingBack.current = true;
        window.history.back();
        return true;
      }
      // A notification may cold-start directly inside a record without any
      // WebView history. Back must still return to that record's list.
      const parent = parentWorkspaceRoute(currentRoute.current);
      if (!parent) return false;
      const serialized = new URLSearchParams(parent).toString();
      window.history.replaceState(
        { wirehouse: true, wirehouseOwner: owner.current, wirehouseDepth: 0 },
        "",
        `${window.location.pathname}${window.location.search}#${serialized}`,
      );
      last.current = serialized;
      restoreRef.current(parent);
      return true;
    });
  }, [enabled]);
  const serialized = new URLSearchParams(route).toString();
  useEffect(() => {
    if (!enabled) return;
    if (owner.current !== ownerId || !last.current) {
      // Never traverse the previous signed-in person's route history. A cold
      // start also establishes a new floor, independent of WebView.canGoBack.
      owner.current = ownerId;
      depth.current = 0;
      movingBack.current = false;
      last.current = "";
    }
    if (restoring.current) {
      restoring.current = false;
      last.current = serialized;
      return;
    }
    if (last.current === serialized) return;
    const previous = new URLSearchParams(last.current);
    const next = new URLSearchParams(serialized);
    const parent = parentWorkspaceRoute(Object.fromEntries(previous));
    const closedRecord =
      Boolean(last.current) &&
      ((Boolean(previous.get("serviceTicket")) &&
        !next.get("serviceTicket") &&
        previous.get("section") === next.get("section")) ||
        (previous.get("screen")?.endsWith("-detail") &&
          parent?.screen === next.get("screen")));
    if (closedRecord && depth.current > 0) {
      last.current = serialized;
      movingBack.current = true;
      window.history.back();
      return;
    }
    const changedScreen = [
      "screen",
      "section",
      "tab",
      "ticket",
      "serviceTicket",
      "tenant",
      "unit",
      ...operationsRouteKeys,
    ].some((key) => previous.get(key) !== next.get(key));
    const method =
      last.current && changedScreen && !closedRecord
        ? "pushState"
        : "replaceState";
    if (method === "pushState" && !closedRecord) depth.current++;
    window.history[method](
      {
        wirehouse: true,
        wirehouseOwner: owner.current,
        wirehouseDepth: depth.current,
      },
      "",
      `${window.location.pathname}${window.location.search}#${serialized}`,
    );
    last.current = serialized;
  }, [serialized, enabled, ownerId]);
}

function parentWorkspaceRoute(
  route: Record<string, string>,
): Record<string, string> | null {
  if (route.serviceTicket && route.section === "service")
    return { ...route, serviceTicket: "" };
  const screens: Record<string, string> = {
    "ticket-detail": route.ticketFrom || "tickets",
    "tenant-detail": "tenants",
    "unit-detail": "units",
  };
  const screen = screens[route.screen];
  return screen ? { ...route, screen } : null;
}
