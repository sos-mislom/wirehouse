import { useEffect, useRef } from "react";
import { apiRequest, runtimeApiBase } from "../api/client";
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
  const response = await fetch(`${runtimeApiBase}/api/notifications`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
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

let sessionToken: string | undefined;
let listening: Promise<void> | undefined;
let registrationChain = Promise.resolve();
let deviceToken: string | undefined;
const readDevice = () => {
  try {
    return window.localStorage.getItem(deviceKey) || deviceToken;
  } catch {
    return deviceToken;
  }
};
const rememberDevice = (value: string | undefined) => {
  deviceToken = value;
  try {
    if (value) window.localStorage.setItem(deviceKey, value);
    else window.localStorage.removeItem(deviceKey);
  } catch {
    /* In-memory registration still works when storage is restricted. */
  }
};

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
          rememberDevice(value);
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
  let permission = await PushNotifications.checkPermissions();
  if (!mounted() || !lifecycle.isCurrent(token)) return;
  if (permission.receive.startsWith("prompt"))
    permission = await PushNotifications.requestPermissions();
  if (!mounted() || !lifecycle.isCurrent(token)) return;
  if (permission.receive === "granted") await PushNotifications.register();
}

// On sign-out the device stops receiving this account's notifications.
export function disablePush(token: string | undefined) {
  sessionToken = undefined;
  lifecycle.clear();
  const device = readDevice();
  rememberDevice(undefined);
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
