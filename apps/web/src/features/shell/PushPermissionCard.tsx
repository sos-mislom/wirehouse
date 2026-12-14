import { useState, useSyncExternalStore } from "react";
import { enablePush, pushPermission } from "../../platform/push";
import { Button } from "../../ui";
import "./push-permission.css";

const laterKey = "warehouse-push-ask-later";
const laterFor = 7 * 24 * 60 * 60 * 1000;
function askedLater() {
  try {
    const at = Number(window.localStorage.getItem(laterKey));
    return Number.isFinite(at) && Date.now() - at < laterFor;
  } catch {
    return false;
  }
}

/**
 * Explains why the app wants notifications before the system dialog. Shown in
 * the mobile app while the permission is still undecided; «Не сейчас» hides it
 * for a week.
 */
export function PushPermissionCard() {
  const state = useSyncExternalStore(pushPermission.subscribe, pushPermission.get);
  const [later, setLater] = useState(askedLater);
  const [busy, setBusy] = useState(false);
  if (state !== "prompt" || later) return null;
  return (
    <section className="push-permission-card" aria-labelledby="push-permission-title">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 10a6 6 0 1 1 12 0c0 4 1.5 5.5 2 6H4c.5-.5 2-2 2-6Zm4 9a2 2 0 0 0 4 0" />
      </svg>
      <div>
        <h2 id="push-permission-title">Уведомления на телефон</h2>
        <p>
          Новые задания, ответы в чате и решения по заявкам придут, даже когда
          приложение закрыто. Телефон спросит разрешение один раз.
        </p>
        <div className="push-permission-card__actions">
          <Button
            variant="primary"
            busy={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await enablePush();
              } finally {
                setBusy(false);
              }
            }}
          >
            Включить уведомления
          </Button>
          <Button
            variant="text"
            className="text-button text-button--neutral"
            disabled={busy}
            onClick={() => {
              try {
                window.localStorage.setItem(laterKey, String(Date.now()));
              } catch {
                /* Hidden for this visit only. */
              }
              setLater(true);
            }}
          >
            Не сейчас
          </Button>
        </div>
      </div>
    </section>
  );
}
