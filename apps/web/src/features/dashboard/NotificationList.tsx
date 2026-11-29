import { useWorkspace } from "../../app/WorkspaceContext";
import { formatDateTime } from "../../shared/format";
import { Button } from "../../ui";
import "./notification-list.css";
import { NotificationSettingsControls } from "./NotificationSettings";

/** One inbox presentation for personal sheets and the desktop workspace. */
export function NotificationList({ onOpen }: { onOpen?: () => void }) {
  const { overview, locale, openNotification, ui } = useWorkspace();
  return (
    <div className="notification-stack notification-list">
      <NotificationSettingsControls />
      {overview.notifications.length ? (
        overview.notifications.map((item) => (
          <Button
            variant="plain"
            className={`notification-card notification-card--${item.tone}`}
            data-unread={item.unread || undefined}
            key={item.id}
            onClick={() => {
              onOpen?.();
              void openNotification(item);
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
              {item.unread ? "Не прочитано" : "Прочитано"}
            </small>
          </Button>
        ))
      ) : (
        <div className="empty-state">{ui.noNotifications}</div>
      )}
    </div>
  );
}
