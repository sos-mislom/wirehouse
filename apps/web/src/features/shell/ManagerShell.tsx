import { DismissibleMessage } from "../../ui";
import { useState } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { PageBoundary } from "../../app/PageBoundary";
import {
  managerMainNav,
  managerExtraNavGroups,
  managerMobileNav,
} from "../../shared/navigation";
import { NavigationIcon } from "./NavigationIcon";
import { Button, IconButton } from "../../ui";
import { WorkspaceHeaderActionHost } from "../../ui/WorkspaceHeaderActions";
import { DocumentPanel } from "../leases/DocumentPanel";
import { ManagerScreen } from "./ManagerScreen";
import { AccountMenu } from "./AccountMenu";
import { RoleAvatar } from "../../ui/RoleAvatar";
import { OfflineBanner } from "./OfflineBanner";
import { canAccessManagerScreen, canUseImport } from "../../shared/manager-screen-access";
import "./manager-mobile-composition.css";
export function ManagerShell({
  accountCloseRequest = 0,
}: {
  accountCloseRequest?: number;
}) {
  const [mobileActionTarget, setMobileActionTarget] =
    useState<HTMLDivElement | null>(null);
  const {
    productBrand,
    mobileMenuButton,
    mobileNavOpen,
    setMobileNavOpen,
    activeManagerNav,
    managerScreen,
    setManagerScreen,
    managerUi,
    locale,
    openTicketCount,
    chatThreads,
    overview,
    session,
    t,
    handleLogout,
    error,
    setError,
    notice,
    setNotice,
  } = useWorkspace();
  const screenLabel = (screen: keyof typeof managerUi.nav) =>
    screen === "import" && !canUseImport(session.user, overview)
      ? locale === "ru" ? "Экспорт" : "Export"
      : managerUi.nav[screen];
  const mobileTitleInBar = [
    "dashboard",
    "tickets",
    "objects",
    "units",
    "tenants",
    "leases",
    "billing",
    "chat",
    "operations",
    "notifications",
    "staff",
    "import",
    "profile",
  ].includes(managerScreen);
  const navItem = (
    screen:
      | (typeof managerMainNav)[number]
      | (typeof managerExtraNavGroups)[number]["screens"][number],
  ) => {
    const count =
      screen === "tickets"
        ? openTicketCount
        : screen === "notifications"
          ? overview.notifications.filter((item) => item.unread).length
          : screen === "chat"
            ? chatThreads.reduce(
                (total, thread) => total + thread.unreadCount,
                0,
              )
            : 0;
    return (
      <Button
        variant="plain"
        type="button"
        key={screen}
        className={`mvp-nav-button ${activeManagerNav === screen ? "mvp-nav-button--active" : ""}`}
        aria-current={activeManagerNav === screen ? "page" : undefined}
        onClick={() => {
          setManagerScreen(screen);
          setMobileNavOpen(false);
        }}
      >
        <NavigationIcon name={screen} />
        <span className="mvp-nav-button__label">{screenLabel(screen)}</span>
        {count > 0 && <small>{count}</small>}
      </Button>
    );
  };
  return (
    <WorkspaceHeaderActionHost.Provider value={mobileActionTarget}>
      <main className="mvp-shell">
        <header className="mobile-app-bar">
          <h1>{screenLabel(activeManagerNav)}</h1>
          <IconButton
            label={mobileNavOpen ? "Закрыть меню" : "Меню"}
            ref={mobileMenuButton}
            className="mobile-menu-button"
            aria-controls="workspace-navigation"
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen(!mobileNavOpen)}
          >
            <NavigationIcon name={mobileNavOpen ? "close" : "menu"} />
          </IconButton>
          <AccountMenu closeRequest={accountCloseRequest} />
        </header>
        {mobileNavOpen && (
          <Button
            variant="plain"
            type="button"
            className="mobile-nav-scrim"
            aria-label="Закрыть меню"
            onClick={() => setMobileNavOpen(false)}
          />
        )}
        <aside
          id="workspace-navigation"
          className={`mvp-sidebar ${mobileNavOpen ? "mobile-nav-open" : ""}`}
        >
          <div className="mvp-brand">
            <strong>{productBrand.name}</strong>
          </div>

          <nav
            aria-label="Разделы приложения"
            className="workspace-navigation-groups"
          >
            <div className="mvp-nav-group" aria-label="Основные разделы">
              {managerMainNav.filter((screen) => canAccessManagerScreen(session.user, screen, overview)).map(navItem)}
            </div>
            <div className="workspace-extra-nav">
              <div
                id="workspace-extra-groups"
                className="workspace-extra-groups"
              >
                {managerExtraNavGroups.map((group) => ({ ...group,
                  screens: group.screens.filter((screen) => canAccessManagerScreen(session.user, screen, overview)),
                })).filter((group) => group.screens.length > 0).map((group) => (
                  <div className="mvp-nav-group" key={group.label}>
                    <h2 className="navigation-group-label">{group.label}</h2>
                    {group.screens.map(navItem)}
                  </div>
                ))}
              </div>
            </div>
          </nav>

          <div className="mvp-user">
            <AccountMenu
              closeRequest={accountCloseRequest}
              sidebarIdentity={
                <>
                  <RoleAvatar role={session.user.role} size={32} />
                  <span className="mvp-user__identity">
                    <strong>{session.user.fullName}</strong>
                    <small>
                      {t.roles[session.user.role]} ·{" "}
                      {session.user.role === "admin"
                        ? "Все объекты"
                        : (overview.properties.find(
                            (p) => p.id === session.user.propertyId,
                          )?.name ?? "Объект не назначен")}
                    </small>
                  </span>
                </>
              }
            />
            <IconButton
              label="Выйти"
              className="sidebar-logout"
              onClick={handleLogout}
            >
              <NavigationIcon name="logout" />
            </IconButton>
          </div>
        </aside>

        <section
          className="mvp-main"
          data-workspace-screen={managerScreen}
          data-mobile-title-in-bar={mobileTitleInBar || undefined}
          inert={mobileNavOpen || undefined}
        >
          <div
            className="manager-page-actions"
            role="group"
            aria-label="Действия страницы"
            ref={setMobileActionTarget}
          />
          <OfflineBanner />
          {error ? (
            <DismissibleMessage message={error} className="banner banner--error" role="alert" onDismiss={() => setError("")} />
          ) : null}
          {notice ? (
            <DismissibleMessage message={notice} className="banner banner--notice" role="status" onDismiss={() => setNotice("")} />
          ) : null}
          {<DocumentPanel />}

          <PageBoundary>
            <ManagerScreen />
          </PageBoundary>
        </section>
        <nav
          className="mobile-primary-nav"
          aria-label="Быстрые переходы"
          inert={mobileNavOpen || undefined}
        >
          {managerMobileNav.filter((screen) => canAccessManagerScreen(session.user, screen, overview)).map((screen) => (
            <Button
              variant="plain"
              type="button"
              key={screen}
              aria-current={activeManagerNav === screen ? "page" : undefined}
              onClick={() => {
                setManagerScreen(screen);
                setMobileNavOpen(false);
              }}
            >
              <NavigationIcon name={screen} />
              <span>{screenLabel(screen)}</span>
            </Button>
          ))}
        </nav>
      </main>
    </WorkspaceHeaderActionHost.Provider>
  );
}
