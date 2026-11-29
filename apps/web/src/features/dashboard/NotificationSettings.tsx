import { useEffect, useState, type FormEvent } from "react";
import type {
  NotificationPreferences,
  NotificationDeliveryLogItem,
} from "../../../../../packages/contracts/src/notifications";
import { useWorkspace } from "../../app/WorkspaceContext";
import { apiRequest } from "../../api/client";
import { Badge, Button, Checkbox, IconButton, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { ActionIcon } from "../business/ActionIcon";
import { Feedback, useResource } from "../business/shared";
import { formatDateTime } from "../../shared/format";
import "./notification-settings.css";

const labels = {
  tickets: "Заявки",
  messages: "Сообщения",
  readings: "Показания",
  billing: "Начисления",
  documents: "Документы",
  announcements:'Объявления',
} as const;
const initial: NotificationPreferences = {
  categories: {
    tickets: { push: true, email: true },
    messages: { push: true, email: true },
    readings: { push: true, email: true },
    billing: { push: true, email: true },
    documents: { push: true, email: true },
    announcements:{push:true,email:true},
  },
};
type Settings = NotificationPreferences & {
  inboxRequired: boolean;
  channels: {
    pushAvailable: boolean;
    emailAvailable: boolean;
    emailAddressAvailable: boolean;
  };
};

function Preferences({
  onDirtyChange,
  onBusyChange,
}: {
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const { session } = useWorkspace();
  const resource = useResource<Settings>(
    session.token,
    "/api/notifications/preferences",
    {
      ...initial,
      inboxRequired: true,
      channels: {
        pushAvailable: false,
        emailAvailable: false,
        emailAddressAvailable: false,
      },
    },
  );
  const [draft, setDraft] = useState<NotificationPreferences | null>(null);
  const current = draft ?? resource.data;
  useEffect(() => onBusyChange(resource.busy), [resource.busy, onBusyChange]);
  const save = (event: FormEvent) => {
    event.preventDefault();
    void resource
      .run(
        () =>
          apiRequest("/api/notifications/preferences", {
            token: session.token,
            method: "PUT",
            body: { categories: current.categories },
          }),
        "Настройки сохранены",
      )
      .then((saved) => {
        if (saved) {
          setDraft(null);
          onDirtyChange(false);
        }
      });
  };
  return (
    <form className="notification-preferences" onSubmit={save}>
      <Feedback {...resource} />
      <p className="field-hint">События сохраняются в ленте.</p>
      {!resource.data.channels.pushAvailable && (
        <p className="field-hint">
          Push пока не подключён. Ваш выбор сохранится.
        </p>
      )}
      {!resource.data.channels.emailAvailable ? (
        <p className="field-hint">Почта пока не подключена.</p>
      ) : (
        !resource.data.channels.emailAddressAvailable && (
          <p className="field-hint">
            Для уведомлений на почту нужен адрес в профиле.
          </p>
        )
      )}
      <div className="notification-preferences-head" aria-hidden="true">
        <span>События</span>
        <span>Push</span>
        <span>Почта</span>
      </div>
      {Object.entries(labels).map(([key, label]) => {
        const category = key as keyof typeof labels;
        return (
          <fieldset key={category} className="notification-preference-row">
            <legend>{label}</legend>
            {(["push", "email"] as const).map((channel) => (
              <Checkbox
                key={channel}
                aria-label={`${label}: ${channel === "push" ? "push" : "почта"}`}
                disabled={
                  resource.busy ||
                  resource.loading ||
                  (channel === "email" &&
                    (!resource.data.channels.emailAvailable ||
                      !resource.data.channels.emailAddressAvailable))
                }
                checked={current.categories[category][channel]}
                onChange={(event) => {
                  setDraft({
                    categories: {
                      ...current.categories,
                      [category]: {
                        ...current.categories[category],
                        [channel]: event.target.checked,
                      },
                    },
                  });
                  onDirtyChange(true);
                }}
              >
                <span className="notification-settings-sr-only">
                  {channel === "push" ? "Push" : "Почта"}
                </span>
              </Checkbox>
            ))}
          </fieldset>
        );
      })}
      <Button
        variant="primary"
        type="submit"
        busy={resource.busy}
        disabled={resource.loading || !draft}
      >
        Сохранить
      </Button>
    </form>
  );
}

const statusLabels: Record<string, string> = {
  pending: "В очереди",
  sending: "Отправляется",
  accepted: "Принято провайдером",
  delivered: "Доставлено",
  failed: "Ошибка отправки",
  unknown: "Результат неизвестен",
  skipped: "Не отправлено",
};
const eventLabels: Record<string, string> = {
  ticket_created: "Новая заявка",
  ticket_updated: "Обновление заявки",
  ticket_comment_added: "Сообщение",
  reading_submitted: "Новое показание",
  reading_accepted: "Показание принято",
  reading_rejected: "Показание отклонено",
  statement_updated: "Обновление начислений",
  document_added: "Новый документ",
};
const errorLabel = (code: string) =>
  ({
    PREFERENCE_DISABLED: "Отключено получателем",
    PROVIDER_UNAVAILABLE: "Канал не подключён",
    RECIPIENT_UNAVAILABLE: "Не указан адрес получателя",
    ACCESS_REVOKED: "Доступ получателя отозван",
    NO_ACTIVE_DEVICE: "Нет подключённого устройства",
    TRANSPORT_OUTCOME_UNKNOWN:
      "Ответ службы доставки не получен. Повторная отправка не выполнялась.",
  })[code] ?? "Служба доставки отклонила отправку";
function DeliveryLog() {
  const { session, locale } = useWorkspace();
  const [status, setStatus] = useState("");
  const [channel, setChannel] = useState("");
  const [offset, setOffset] = useState(0);
  const resource = useResource<{
    items: NotificationDeliveryLogItem[];
    total: number;
    offset: number;
    limit: number;
  }>(
    session.token,
    `/api/notifications/deliveries?status=${status}&channel=${channel}&offset=${offset}`,
    { items: [], total: 0, offset: 0, limit: 50 },
  );
  return (
    <div className="notification-delivery-log">
      <Feedback {...resource} />
      <div className="notification-log-filters">
        <label>
          Статус
          <Select
            aria-label="Статус доставки"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">Все</option>
            {Object.entries(statusLabels).map(([value, text]) => (
              <option value={value} key={value}>
                {text}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Канал
          <Select
            aria-label="Канал доставки"
            value={channel}
            onChange={(e) => {
              setChannel(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">Все</option>
            <option value="push">Push</option>
            <option value="email">Почта</option>
          </Select>
        </label>
      </div>
      {!resource.loading && !resource.data.items.length && (
        <p className="empty-state">Отправок с такими условиями нет.</p>
      )}
      <ul className="notification-deliveries">
        {resource.data.items.map((item) => (
          <li key={item.id}>
            <div>
              <strong>{eventLabels[item.type] ?? "Уведомление"}</strong>
              <small>
                {item.channel === "push" ? "Push" : "Почта"} ·{" "}
                {formatDateTime(item.createdAt, locale)}
              </small>
            </div>
            <Badge
              tone={
                item.status === "failed" || item.status === "unknown"
                  ? "warning"
                  : "neutral"
              }
            >
              {statusLabels[item.status] ?? item.status}
            </Badge>
            {item.errorCode && <p>{errorLabel(item.errorCode)}</p>}
          </li>
        ))}
      </ul>
      <div className="notification-log-pagination">
        <Button
          disabled={!offset}
          onClick={() => setOffset((n) => Math.max(0, n - 50))}
        >
          Назад
        </Button>
        <span>
          {resource.data.total
            ? `${offset + 1}–${Math.min(offset + 50, resource.data.total)} из ${resource.data.total}`
            : "0"}
        </span>
        <Button
          disabled={offset + 50 >= resource.data.total}
          onClick={() => setOffset((n) => n + 50)}
        >
          Далее
        </Button>
      </div>
    </div>
  );
}

export function NotificationSettingsControls({
  profile = false,
}: {
  profile?: boolean;
}) {
  const { session } = useWorkspace();
  const [view, setView] = useState<"preferences" | "history" | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setView(null);
    setDirty(false);
    setBusy(false);
  };
  return (
    <>
      <div
        className={
          profile
            ? "notification-profile-controls"
            : "notification-settings-controls"
        }
      >
        {profile ? (
          <Button
            className="account-profile-action"
            onClick={() => setView("preferences")}
          >
            <ActionIcon name="settings" />
            Настройки уведомлений
          </Button>
        ) : (
          <IconButton
            label="Настройки уведомлений"
            onClick={() => setView("preferences")}
          >
            <ActionIcon name="settings" />
          </IconButton>
        )}
        {session.user.role === "admin" && (
          <IconButton
            label="Журнал доставки"
            onClick={() => setView("history")}
          >
            <ActionIcon name="list" />
          </IconButton>
        )}
      </div>
      {view && (
        <SidePanel
          title={
            view === "preferences" ? "Настройки уведомлений" : "Журнал доставки"
          }
          onClose={close}
          dirty={dirty}
          busy={busy}
        >
          {view === "preferences" ? (
            <Preferences onDirtyChange={setDirty} onBusyChange={setBusy} />
          ) : (
            <DeliveryLog />
          )}
        </SidePanel>
      )}
    </>
  );
}
