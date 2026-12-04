import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { Button, IconButton } from "../../ui";
import { SidePanel, SidePanelPlacementProvider } from "../../ui/SidePanel";
import { RoleAvatar } from "../../ui/RoleAvatar";
import { NotificationList } from "../dashboard/NotificationList";
import { NotificationSettingsControls } from "../dashboard/NotificationSettings";
import { SessionManager } from "../auth/SessionManager";
import { sessionIdentity } from "../../platform/session-identity";
import { NavigationIcon } from "./NavigationIcon";
import { ServerConnectionIndicator } from "./ServerConnectionIndicator";
import { BotLinkPanel } from "../../MessengerButtons";
import "./account-menu.css";

type AccountSheet = "notifications" | "profile";

/** The same account controls and sheets in every role's application bar. */
export function AccountMenu({
  closeRequest = 0,
  sidebarIdentity,
}: {
  closeRequest?: number;
  sidebarIdentity?: ReactNode;
}) {
  const {
    session,
    overview,
    t,
    locale,
    handleLogout,
    mobileNavOpen,
    setMobileNavOpen,
    isManagerShell,
    setManagerScreen,
  } = useWorkspace();
  const [sheet, setSheet] = useState<AccountSheet | null>(null);
  const [open, setOpen] = useState(false);
  const [pageTitle, setPageTitle] = useState("");
  const bell = useRef<HTMLButtonElement>(null);
  const id = useId();
  const unread = overview.notifications.filter((item) => item.unread).length;
  const close = () => {
    setOpen(false);
    setSheet(null);
  };
  // Routine credential renewal must not close a sheet and discard its draft.
  useEffect(close, [sessionIdentity(session.token), closeRequest]);
  useEffect(() => {
    if (mobileNavOpen) close();
  }, [mobileNavOpen]);
  const toggle = (next: AccountSheet) => {
    setMobileNavOpen(false);
    if (sheet === next && open) {
      setOpen(false);
      return;
    }
    if (!sheet) {
      setPageTitle(
        bell.current?.closest("header")?.querySelector("h1")?.innerText ?? "",
      );
    }
    setSheet(next);
    setOpen(true);
  };
  const controls = (inSheet = false) => (
    <>
      <IconButton
        label="Уведомления"
        ref={inSheet ? undefined : bell}
        className="account-trigger account-notifications-button ui-icon-button--counted"
        aria-haspopup="dialog"
        aria-expanded={sheet === "notifications" && open}
        aria-describedby={
          unread ? `${id}-${inSheet ? "sheet" : "bar"}-unread` : undefined
        }
        onClick={() => toggle("notifications")}
      >
        <NavigationIcon name="notifications" />
        {unread > 0 && (
          <small
            className="ui-icon-button__count"
            id={`${id}-${inSheet ? "sheet" : "bar"}-unread`}
          >
            <span className="account-unread-label">Непрочитанных: </span>
            {unread > 99 ? "99+" : unread}
          </small>
        )}
      </IconButton>
      <span className="account-profile-controls">
        <ServerConnectionIndicator />
        <IconButton
          label="Профиль"
          className="account-trigger account-profile-button"
          aria-haspopup="dialog"
          aria-expanded={sheet === "profile" && open}
          onClick={() => toggle("profile")}
        >
          <RoleAvatar role={session.user.role} size={32} />
        </IconButton>
      </span>
    </>
  );
  const title = sheet === "profile" ? "Профиль" : "Уведомления";
  return (
    <>
      {sidebarIdentity ? (
        <button
          type="button"
          className="personal-account__profile"
          aria-label={locale === "ru" ? "Профиль" : "Profile"}
          aria-haspopup="dialog"
          aria-expanded={sheet === "profile" && open}
          onClick={() => toggle("profile")}
        >
          {sidebarIdentity}
        </button>
      ) : controls()}
      {sheet && (
        <SidePanelPlacementProvider value={sidebarIdentity ? "side" : "bottom"}>
          <SidePanel
            title={title}
            placement={sidebarIdentity ? "side" : "bottom"}
            open={open}
            headerActions={
              sheet === "notifications" ? (
                <NotificationSettingsControls />
              ) : undefined
            }
            onClose={close}
            chrome={!sidebarIdentity && (
              <header className="mobile-app-bar account-sheet-bar">
                <span className="account-sheet-context">
                  {pageTitle === title ? "" : pageTitle}
                </span>
                {controls(true)}
              </header>
            )}
          >
            {sheet === "notifications" ? (
              <NotificationList onOpen={close} />
            ) : (
              <>
                <div className="account-profile">
                  <RoleAvatar role={session.user.role} size={48} />
                  <div>
                    <strong>{session.user.fullName}</strong>
                    <small>{t.roles[session.user.role]}</small>
                  </div>
                </div>
                <BotLinkPanel token={session.token} compact />
                <NotificationSettingsControls profile />
                <SessionManager />
                {isManagerShell && (
                  <Button
                    className="account-profile-action"
                    onClick={() => {
                      close();
                      setManagerScreen("profile");
                    }}
                  >
                    <NavigationIcon name="profile" />
                    Настройки профиля
                  </Button>
                )}
                <Button
                  className="account-profile-action"
                  onClick={handleLogout}
                >
                  <NavigationIcon name="logout" />
                  {locale === "ru" ? "Выйти из аккаунта" : "Sign out"}
                </Button>
              </>
            )}
          </SidePanel>
        </SidePanelPlacementProvider>
      )}
    </>
  );
}
