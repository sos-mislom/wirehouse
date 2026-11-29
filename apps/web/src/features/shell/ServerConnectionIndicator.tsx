import { useSyncExternalStore } from "react";
import { serverConnection } from "../../platform/server-connection";
import "./server-connection.css";

/** Connection to our API, rather than the device's Wi-Fi connection. */
export function ServerConnectionIndicator() {
  const state = useSyncExternalStore(
    serverConnection.subscribe,
    serverConnection.get,
  );
  const label =
    state === "online"
      ? "Связь с сервером установлена"
      : state === "offline"
        ? "Нет связи с сервером"
        : "Подключение к серверу";
  return (
    <span
      className="server-connection-indicator"
      data-connection-state={state}
      role="status"
      aria-label={label}
      title={label}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d={
            state === "offline"
              ? "M4 19v-4M9 19v-8M14 19V7M20 6v7m0 5v.1"
              : "M4 19v-4M9 19v-8M14 19V7M19 19V3"
          }
        />
      </svg>
    </span>
  );
}
