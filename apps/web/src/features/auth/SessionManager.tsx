import { DismissibleMessage } from "../../ui";
import { useEffect, useState } from "react";
import { apiRequest } from "../../api/client";
import { clearAuthentication } from "../../api/session";
import { useWorkspace } from "../../app/WorkspaceContext";
import type { AuthSessionView } from "../../../../../packages/contracts/src/auth-sessions";
import { Button, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { formatDateTime } from "../../shared/format";
import "./auth-sessions.css";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";

export function SessionManager() {
  const { session } = useWorkspace();
  const canManageOthers =
    session.user.role === "admin" &&
    hasPermission(session.user, "users.manage");
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState(session.user.id);
  const [users, setUsers] = useState<{ id: string; fullName: string }[]>([]);
  const [items, setItems] = useState<AuthSessionView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!canManageOthers && userId !== session.user.id) {
      setUserId(session.user.id);
      setItems([]);
      setUsers([]);
    }
  }, [canManageOthers, userId, session.user.id]);
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width:1080px)").matches,
  );
  useEffect(() => {
    const query = matchMedia("(max-width:1080px)"),
      update = () => setCompact(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setBusy(true);
    setError("");
    void Promise.all([
      apiRequest<{ items: AuthSessionView[] }>(
        `/api/auth/sessions?userId=${encodeURIComponent(userId)}`,
        { token: session.token, signal: controller.signal },
      ),
      canManageOthers
        ? apiRequest<{ items: { id: string; fullName: string }[] }>(
            "/api/auth/session-users",
            { token: session.token, signal: controller.signal },
          )
        : Promise.resolve({ items: [] }),
    ])
      .then(([sessions, people]) => {
        if (!controller.signal.aborted) {
          setItems(sessions.items);
          setUsers(people.items);
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setError(
            failure instanceof Error
              ? failure.message
              : "Не удалось получить сессии",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [open, userId, session.token, revision, canManageOthers]);
  const action = async (
    id: string,
    kind: "revoke" | "block-device" | "unblock-device",
  ) => {
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/auth/sessions/${id}/${kind}`, {
        method: "POST",
        token: session.token,
        body: {},
      });
      if (
        items.find((item) => item.id === id)?.current &&
        kind !== "unblock-device"
      )
        await clearAuthentication({ signedOut: true });
      else setRevision((value) => value + 1);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Не удалось изменить сессию",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button className="account-profile-action" onClick={() => setOpen(true)}>
        Устройства и сессии
      </Button>
      {open && (
        <SidePanel
          title="Устройства и сессии"
          onClose={() => setOpen(false)}
          busy={busy}
          placement={compact ? "bottom" : "side"}
        >
          <div className="auth-sessions-controls">
            {canManageOthers && (
              <label>
                <span>Пользователь</span>
                <Select
                  value={userId}
                  onChange={(event) => setUserId(event.target.value)}
                >
                  {users.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.fullName}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {error && (
              <DismissibleMessage message={error} className="banner banner--error" role="alert" onDismiss={() => setError("")} />
            )}
            {busy && <p role="status">Загрузка…</p>}
            <div className="mvp-list">
              {(canManageOthers || userId === session.user.id ? items : []).map(
                (item) => (
                  <article key={item.id} className="auth-session-card">
                    <h3>
                      {item.deviceLabel}
                      {item.current ? " · Это устройство" : ""}
                    </h3>
                    <p>
                      {item.transport === "native" ? "Приложение" : "Браузер"} ·{" "}
                      {item.blocked
                        ? "Устройство заблокировано"
                        : item.revokedAt
                          ? "Сессия завершена"
                          : Date.parse(item.expiresAt) <= Date.now()
                            ? "Срок истёк"
                            : "Активна"}
                    </p>
                    <p>
                      Последнее продление:{" "}
                      {formatDateTime(item.lastSeenAt, "ru")}
                    </p>
                    <div className="auth-session-actions">
                      {!item.revokedAt && (
                        <Button
                          disabled={busy}
                          onClick={() => void action(item.id, "revoke")}
                        >
                          Завершить сеанс
                        </Button>
                      )}
                      {!item.blocked && (
                        <Button
                          disabled={busy}
                          onClick={() => void action(item.id, "block-device")}
                        >
                          Заблокировать устройство
                        </Button>
                      )}
                      {item.blocked && canManageOthers && (
                        <Button
                          disabled={busy}
                          onClick={() => void action(item.id, "unblock-device")}
                        >
                          Разблокировать устройство
                        </Button>
                      )}
                    </div>
                  </article>
                ),
              )}
            </div>
            {!busy && !items.length && <p>Сессий пока нет</p>}
          </div>
        </SidePanel>
      )}
    </>
  );
}
