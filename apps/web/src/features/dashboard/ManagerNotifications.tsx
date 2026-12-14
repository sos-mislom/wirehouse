import { useWorkspace } from "../../app/WorkspaceContext";
import { PageAction } from "../../ui";
import { NotificationList } from "./NotificationList";
import { ActionIcon } from "../business/ActionIcon";
import { WorkspaceHeaderActions } from "../../ui/WorkspaceHeaderActions";
import { NotificationSettingsControls } from "./NotificationSettings";
export function ManagerNotifications() {
  const { managerUi, overview, markAllNotificationsRead, locale } =
    useWorkspace();
  return (
    <section className="mvp-page notifications-page">
      <div className="mvp-page-header">
        <div>
          <h2>{managerUi.titles.notifications}</h2>
        </div>
          <WorkspaceHeaderActions>
            <NotificationSettingsControls />
            {overview.notifications.some((item) => item.unread) ? (
            <PageAction
              label={locale === "ru" ? "Прочитать все" : "Mark all as read"}
              onClick={() => void markAllNotificationsRead()}
              type="button"
              icon={<ActionIcon name="check" />}
            />
            ) : null}
          </WorkspaceHeaderActions>
      </div>

      <NotificationList />
    </section>
  );
}
