import { useWorkspace } from "../../app/WorkspaceContext";
import { IconButton } from "../../ui";
import { NotificationList } from "./NotificationList";
import { ActionIcon } from "../business/ActionIcon";
import { WorkspaceHeaderActions } from "../../ui/WorkspaceHeaderActions";
export function ManagerNotifications() {
  const { managerUi, overview, markAllNotificationsRead, locale } =
    useWorkspace();
  return (
    <section className="mvp-page notifications-page">
      <div className="mvp-page-header">
        <div>
          <h2>{managerUi.titles.notifications}</h2>
        </div>
        {overview.notifications.some((item) => item.unread) ? (
          <WorkspaceHeaderActions>
            <IconButton
              label={locale === "ru" ? "Отметить прочитанными" : "Mark as read"}
              onClick={() => void markAllNotificationsRead()}
              type="button"
            >
              <ActionIcon name="check" />
            </IconButton>
          </WorkspaceHeaderActions>
        ) : null}
      </div>

      <NotificationList />
    </section>
  );
}
