import { useEffect, useRef } from "react";
import { apiRequest, authenticatedFetch } from "../api/client";
import { isNativeApp } from "./native";
import type { NotificationItem } from "../shared/types";
import {
  createPushLifecycle,
  type NativeNotificationTarget,
} from "./push-lifecycle";
export type { NativeNotificationTarget } from "./push-lifecycle";

// Only registration needs provider configuration. The action listener is safe
// without Firebase and handles notifications retained across a cold start.
const configuredPlatforms = String(import.meta.env.VITE_WAREHOUSE_PUSH ?? "")
  .split(",")
  .map((platform) => platform.trim());
const deviceKey = "warehouse-push-device";

const capacitor = () =>
  (
    globalThis as {
      Capacitor?: {
        getPlatform?: () => string;
        isPluginAvailable?: (name: string) => boolean;
      };
    }
  ).Capacitor;
const nativePlatform = () => {
  const platform = capacitor()?.getPlatform?.();
  return platform === "android" || platform === "ios" ? platform : null;
};

const lifecycle = createPushLifecycle(async (token, target) => {
  // Push payloads and previous cached responses do not grant entity access.
  // This endpoint recomputes the current recipient's ACL for the exact session.
  const response = await authenticatedFetch("/api/notifications", token, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  if (response.status >= 500 || response.status === 429)
    throw new Error("Notification server temporarily unavailable");
  if (!response.ok) return false;
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("Invalid notification response");
  const body: { items?: NotificationItem[] } = await response.json();
  const matches = body.items?.filter(
    (item) =>
      item.entityType === target.entityType &&
      item.entityId === target.entityId,
  );
  if (!matches?.length) return false;
  // A later comment and an earlier status can reference the same ticket.
  // Preserve the tapped kind; never replace it with an older cached event.
  const item = target.type
    ? matches.find((item) => item.type === target.type)
    : matches[0];
  return {
    ...target,
    ...(item && typeof item.id === "string" && item.id.length > 0
      ? { inboxItem: item }
      : {}),
  };
});

// The system permission dialog is shown only after the person taps
// «Включить уведомления» on our explanation, never straight after sign-in.
export type PushPermissionState = "unknown" | "prompt" | "granted" | "denied";
let permissionState: PushPermissionState = "unknown";
const permissionListeners = new Set<() => void>();
function setPermission(receive: string | undefined) {
  const next: PushPermissionState =
    receive === "granted"
      ? "granted"
      : receive === "denied"
        ? "denied"
        : receive?.startsWith("prompt")
          ? "prompt"
          : "unknown";
  if (next === permissionState) return;
  permissionState = next;
  permissionListeners.forEach((listener) => listener());
}
export const pushPermission = {
  subscribe(listener: () => void) {
    permissionListeners.add(listener);
    return () => {
      permissionListeners.delete(listener);
    };
  },
  get: () => permissionState,
};

let sessionToken: string | undefined;
let listening: Promise<void> | undefined;
let registrationChain = Promise.resolve();
let deviceToken: string | undefined;
// The OS supplies its registration token on each native registration. Keeping it
// in memory is sufficient; the server also checks the bound session at send time.
function takeLegacyDevice() {
  try {
    const value = window.localStorage.getItem(deviceKey);
    window.localStorage.removeItem(deviceKey);
    return value || undefined;
  } catch {
    return undefined;
  }
}

async function installPushListeners() {
  if (
    !isNativeApp ||
    !nativePlatform() ||
    !capacitor()?.isPluginAvailable?.("PushNotifications")
  )
    return;
  listening ??= (async () => {
    const { PushNotifications } = await import("@capacitor/push-notifications");
    const handles = [];
    try {
      handles.push(
        await PushNotifications.addListener("registration", ({ value }) => {
          const owner = sessionToken;
          const platform = nativePlatform();
          if (!owner || !platform) return;
          deviceToken = value;
          // Serialize account changes, so a late old registration cannot replace
          // the current account's device mapping on the server.
          registrationChain = registrationChain
            .catch(() => undefined)
            .then(async () => {
              if (!lifecycle.isCurrent(owner)) return;
              await apiRequest("/api/push/devices", {
                method: "POST",
                token: owner,
                body: { token: value, platform },
              });
            });
          void registrationChain.catch(() => undefined);
        }),
      );
      handles.push(
        await PushNotifications.addListener(
          "pushNotificationActionPerformed",
          ({ notification }) =>
            lifecycle.tap(notification.id, notification.data),
        ),
      );
      handles.push(
        await PushNotifications.addListener("pushNotificationReceived", () =>
          lifecycle.received(),
        ),
      );
      const { App } = await import("@capacitor/app");
      handles.push(
        await App.addListener("appStateChange", ({ isActive }) => {
          if (!isActive) return;
          lifecycle.received();
          void lifecycle.resume();
        }),
      );
      window.addEventListener("online", () => void lifecycle.resume());
    } catch (error) {
      await Promise.allSettled(handles.map((handle) => handle.remove()));
      listening = undefined;
      throw error;
    }
  })();
  await listening;
}

async function registerPush(token: string, mounted: () => boolean) {
  const platform = nativePlatform();
  if (!platform || !configuredPlatforms.includes(platform)) return;
  await installPushListeners();
  if (!mounted() || !lifecycle.isCurrent(token)) return;
  const { PushNotifications } = await import("@capacitor/push-notifications");
  const permission = await PushNotifications.checkPermissions();
  if (!mounted() || !lifecycle.isCurrent(token)) return;
  setPermission(permission.receive);
  if (permission.receive === "granted") await PushNotifications.register();
}

/** Called from the explanation card: only now does the system dialog appear. */
export async function enablePush() {
  const token = sessionToken;
  const platform = nativePlatform();
  if (!token || !platform || !configuredPlatforms.includes(platform)) return;
  await installPushListeners();
  const { PushNotifications } = await import("@capacitor/push-notifications");
  const permission = await PushNotifications.requestPermissions();
  setPermission(permission.receive);
  if (permission.receive === "granted" && lifecycle.isCurrent(token))
    await PushNotifications.register();
}

// On sign-out the device stops receiving this account's notifications.
export function disablePush(token: string | undefined) {
  sessionToken = undefined;
  setPermission(undefined);
  lifecycle.clear();
  const device = deviceToken ?? takeLegacyDevice();
  deviceToken = undefined;
  if (!token || !device) return;
  registrationChain = registrationChain
    .catch(() => undefined)
    .then(() =>
      apiRequest<void>("/api/push/devices/remove", {
        method: "POST",
        token,
        body: { token: device },
      }),
    );
  void registrationChain.catch(() => undefined);
}

export function usePushNotifications(
  token: string | undefined,
  onOpen: (target: NativeNotificationTarget) => void,
  onReceive?: () => void,
) {
  const callbacks = useRef({ onOpen, onReceive });
  callbacks.current = { onOpen, onReceive };
  useEffect(() => {
    if (!isNativeApp) return;
    const legacy = takeLegacyDevice();
    deviceToken ??= legacy;
    let mounted = true;
    sessionToken = token;
    const release = lifecycle.bind(
      token
        ? {
            token,
            open: (target) => callbacks.current.onOpen(target),
            received: () => callbacks.current.onReceive?.(),
          }
        : undefined,
    );
    void installPushListeners()
      .then(() => {
        if (token && mounted) return registerPush(token, () => mounted);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
      release();
      if (sessionToken === token) sessionToken = undefined;
    };
  }, [token]);
}
