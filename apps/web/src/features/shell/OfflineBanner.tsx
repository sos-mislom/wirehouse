import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { offlineStatus } from "../../platform/offline-cache";
import { serverConnection } from "../../platform/server-connection";
import { IconButton } from "../../ui";
import "./server-connection.css";

const savedAtLabel = (savedAt: number) => {
  const saved = new Date(savedAt);
  const time = saved.toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return saved.toDateString() === new Date().toDateString()
    ? `сегодня в ${time}`
    : `${saved.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })} в ${time}`;
};

// Shown in the mobile app while reads are answered from saved data. The
// commands named here are the ones platform/outbox.ts queues.
export function OfflineBanner() {
  const state = useSyncExternalStore(
    serverConnection.subscribe,
    serverConnection.get,
  );
  const [expanded, setExpanded] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const id = useId();
  const identity = serverConnection.identity();
  useEffect(() => {
    setExpanded(false);
  }, [identity]);
  useEffect(() => {
    setHost(
      document.getElementById("personal-server-connection") ??
        document.getElementById("manager-server-connection"),
    );
  }, []);
  const offlineSince = useSyncExternalStore(
    offlineStatus.subscribe,
    offlineStatus.get,
  );
  const label =
    state === "online"
      ? "Связь с сервером установлена"
      : state === "offline"
        ? "Нет связи с сервером"
        : "Подключение к серверу";
  const trigger = (
    <IconButton
      className="server-connection-trigger"
      data-connection-state={state}
      label={label}
      aria-expanded={expanded}
      aria-controls={id}
      onClick={() => setExpanded((value) => !value)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 9a12 12 0 0 1 16 0M7 12a8 8 0 0 1 10 0M10 15a3.5 3.5 0 0 1 4 0" />
        <circle cx="12" cy="18" r="1" />
        {state === "offline" && <path d="M20 14v4m0 3v.1" />}
      </svg>
    </IconButton>
  );
  return (
    <>
      {host ? createPortal(trigger, host) : trigger}
      <section
        id={id}
        className="server-connection-disclosure"
        data-expanded={expanded}
        aria-hidden={!expanded}
        inert={!expanded || undefined}
      >
        <div>
          <div
            className="server-connection-details"
            data-connection-state={state}
          >
            <strong role="status">{label}</strong>
            {state === "offline" && (
              <>
                <p>
                  Заявки, комментарии и фото сохраняются на телефоне и
                  отправятся после восстановления связи.
                </p>
                {offlineSince !== null && (
                  <small>
                    Сохранённые данные: {savedAtLabel(offlineSince)}.
                  </small>
                )}
              </>
            )}
            {state === "connecting" && <p>Проверяем соединение.</p>}
            <IconButton
              label="Свернуть состояние связи"
              onClick={() => setExpanded(false)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 6 12 12M6 18 18 6" />
              </svg>
            </IconButton>
          </div>
        </div>
      </section>
    </>
  );
}
