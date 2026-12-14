import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { offlineStatus } from "../../platform/offline-cache";
import { serverConnection } from "../../platform/server-connection";
import { IconButton } from "../../ui";
import { connectionDetailsEvent } from "./ServerConnectionIndicator";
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
  const [dismissed, setDismissed] = useState(false);
  const previous = useRef(state);
  const identity = serverConnection.identity();
  useEffect(() => {
    setDismissed(false);
  }, [identity]);
  useEffect(() => {
    const show = () => setDismissed(false);
    window.addEventListener(connectionDetailsEvent, show);
    return () => window.removeEventListener(connectionDetailsEvent, show);
  }, []);
  useEffect(() => {
    if (state === "offline" && previous.current !== "offline")
      setDismissed(false);
    previous.current = state;
  }, [state]);
  const offlineSince = useSyncExternalStore(
    offlineStatus.subscribe,
    offlineStatus.get,
  );
  const expanded = state === "offline" && !dismissed;
  return (
    <section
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
          <strong role="status">Нет связи с сервером</strong>
          {state === "offline" && (
            <>
              <p>
                Заявки, комментарии и фото сохраняются на телефоне и отправятся
                после восстановления связи.
              </p>
              {offlineSince !== null && (
                <small>Сохранённые данные: {savedAtLabel(offlineSince)}.</small>
              )}
            </>
          )}
          <IconButton
            label="Скрыть сообщение о связи"
            onClick={() => setDismissed(true)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M6 18 18 6" />
            </svg>
          </IconButton>
        </div>
      </div>
    </section>
  );
}
