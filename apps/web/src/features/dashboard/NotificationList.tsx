import { useState } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { formatDateTime } from "../../shared/format";
import type { NotificationItem } from "../../shared/types";
import { Button } from "../../ui";
import "./notification-list.css";

type Group = { key: string; items: NotificationItem[] };

/** Calendar day of a notification, as a heading: "Сегодня", "Вчера", "5 декабря". */
const dayLabel = (iso: string, locale: string) => {
  const date = new Date(iso);
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(date)) / 86_400_000);
  if (days === 0) return locale === "ru" ? "Сегодня" : "Today";
  if (days === 1) return locale === "ru" ? "Вчера" : "Yesterday";
  return date.toLocaleDateString(locale === "ru" ? "ru-RU" : "en-GB", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
  });
};

/**
 * Consecutive updates about the same record on the same day become one card
 * ("Вода · ещё 4 обновления") instead of five cards in a row.
 */
function groupNotifications(items: NotificationItem[], locale: string) {
  const days: { label: string; groups: Group[] }[] = [];
  for (const item of items) {
    const label = dayLabel(item.createdAt, locale);
    let day = days[days.length - 1];
    if (!day || day.label !== label) days.push((day = { label, groups: [] }));
    const last = day.groups[day.groups.length - 1];
    const record = item.entityId ? `${item.entityType}:${item.entityId}` : "";
    if (last && record && last.key === record) last.items.push(item);
    else day.groups.push({ key: record || item.id, items: [item] });
  }
  return days;
}

const moreLabel = (count: number) => {
  const mod10 = count % 10, mod100 = count % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? "обновление"
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? "обновления"
        : "обновлений";
  return `ещё ${count} ${word}`;
};

/** One inbox presentation for personal sheets and the desktop workspace. */
export function NotificationList({ onOpen }: { onOpen?: () => void }) {
  const { overview, locale, openNotification, markNotificationsRead, ui } = useWorkspace();
  const unreadCount = overview.notifications.filter((item) => item.unread).length;
  const [onlyUnread, setOnlyUnread] = useState(false);
  const shown = onlyUnread
    ? overview.notifications.filter((item) => item.unread)
    : overview.notifications;
  const days = groupNotifications(shown, locale);
  return (
    <div className="notification-stack notification-list">
      {overview.notifications.length > 0 && (
        <div className="notification-filter" role="group" aria-label="Какие уведомления показать">
          <Button variant="plain" aria-pressed={!onlyUnread} onClick={() => setOnlyUnread(false)}>
            Все
          </Button>
          <Button variant="plain" aria-pressed={onlyUnread} onClick={() => setOnlyUnread(true)}>
            Непрочитанные{unreadCount ? ` · ${unreadCount}` : ""}
          </Button>
        </div>
      )}
      {days.length ? (
        days.map((day) => (
          <section className="notification-day" key={day.label} aria-label={day.label}>
            <h3 className="notification-day__label">{day.label}</h3>
            {day.groups.map(({ key, items }) => {
              const [item, ...rest] = items;
              const unread = items.some((entry) => entry.unread);
              return (
                <Button
                  variant="plain"
                  className={`notification-card notification-card--${item.tone}`}
                  data-unread={unread || undefined}
                  key={key}
                  onClick={() => {
                    onOpen?.();
                    void openNotification(item);
                    if (rest.length) void markNotificationsRead(rest);
                  }}
                  type="button"
                >
                  <div className="notification-card-top">
                    <span className="notification-dot" aria-hidden="true" />
                    <strong>{item.title}</strong>
                  </div>
                  <p>{item.message}</p>
                  <small>
                    {formatDateTime(item.createdAt, locale)} ·{" "}
                    {unread ? "Не прочитано" : "Прочитано"}
                    {rest.length > 0 && ` · ${moreLabel(rest.length)}`}
                  </small>
                </Button>
              );
            })}
          </section>
        ))
      ) : (
        <div className="empty-state">
          {onlyUnread && overview.notifications.length
            ? "Непрочитанных уведомлений нет."
            : ui.noNotifications}
        </div>
      )}
    </div>
  );
}
