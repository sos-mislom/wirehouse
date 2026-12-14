import { useOfflineReadErrorReset } from "./useOfflineReadErrorReset";
import { PushPermissionCard } from "./PushPermissionCard";
import { DismissibleMessage } from "../../ui";
import { useWorkspace } from "../../app/WorkspaceContext";
import { PageBoundary } from "../../app/PageBoundary";
import {
  managerMainNav,
  managerExtraNavGroups,
  managerMobileNav,
} from "../../shared/navigation";
import { NavigationIcon } from "./NavigationIcon";
import { Button, IconButton } from "../../ui";
import { DocumentPanel } from "../leases/DocumentPanel";
import { ManagerScreen } from "./ManagerScreen";
import { AccountMenu } from "./AccountMenu";
import { RoleAvatar } from "../../ui/RoleAvatar";
import { OfflineBanner } from "./OfflineBanner";
import { canAccessManagerScreen, canUseImport } from "../../shared/manager-screen-access";
import "./manager-mobile-composition.css";
import { useOpenIncidents } from "../administration/useOpenIncidents";
export function ManagerShell({
  accountCloseRequest = 0,
}: {
  accountCloseRequest?: number;
}) {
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
  useOfflineReadErrorReset(error, setError);
  const userScope =
    session.user.role === "admin"
      ? "Все объекты"
      : (overview.properties.find((p) => p.id === session.user.propertyId)
          ?.name ?? "Объект не назначен");
  const screenLabel = (screen: keyof typeof managerUi.nav) =>
    screen === "import" && !canUseImport(session.user, overview)
      ? locale === "ru" ? "Экспорт" : "Export"
      : managerUi.nav[screen];
  const bottomScreens = managerMobileNav.filter((screen) =>
    canAccessManagerScreen(session.user, screen, overview),
  );
  const bottomCount = (screen: string) =>
    screen === "tickets"
      ? openTicketCount
      : screen === "chat"
        ? chatThreads.reduce((total, thread) => total + thread.unreadCount, 0)
        : 0;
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
    "system",
    "profile",
  ].includes(managerScreen);
  const openIncidents = useOpenIncidents(session.token, session.user.role === "admin");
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
            : screen === "system"
              ? openIncidents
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
        {count > 0 && (
          <small title={screen === "tickets" ? `Открытых заявок: ${count}` : undefined}>
            {count}
          </small>
        )}
      </Button>
    );
  };
  return (
    <>
      <main className="mvp-shell">
        <header className="mobile-app-bar">
          <h1>{screenLabel(activeManagerNav)}</h1>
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
                  <span
                    className="mvp-user__identity"
                    title={`${session.user.fullName}\n${t.roles[session.user.role]} · ${userScope}`}
                  >
                    <strong>{session.user.fullName}</strong>
                    <small>{t.roles[session.user.role]}</small>
                    <small>{userScope}</small>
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
          <OfflineBanner />
          <PushPermissionCard />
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
        {/* One phone navigation: four main sections and "Ещё", which opens
            the same grouped list as the desktop sidebar (as a bottom sheet). */}
        <nav
          className="mobile-primary-nav mobile-primary-nav--with-more"
          aria-label="Быстрые переходы"
        >
          {bottomScreens.map((screen) => (
            <Button
              variant="plain"
              type="button"
              key={screen}
              aria-current={activeManagerNav === screen && !mobileNavOpen ? "page" : undefined}
              onClick={() => {
                setManagerScreen(screen);
                setMobileNavOpen(false);
              }}
            >
              <NavigationIcon name={screen} />
              {bottomCount(screen) > 0 && (
                <small className="mobile-primary-nav__count">
                  {bottomCount(screen) > 99 ? "99+" : bottomCount(screen)}
                </small>
              )}
              <span>{screenLabel(screen)}</span>
            </Button>
          ))}
          <Button
            variant="plain"
            type="button"
            ref={mobileMenuButton}
            className="mobile-more-button"
            aria-label={mobileNavOpen ? "Закрыть меню" : "Ещё разделы"}
            aria-controls="workspace-navigation"
            aria-expanded={mobileNavOpen}
            data-active={(!bottomScreens.some((screen) => screen === activeManagerNav)) || mobileNavOpen || undefined}
            onClick={() => setMobileNavOpen(!mobileNavOpen)}
          >
            <NavigationIcon name={mobileNavOpen ? "close" : "more"} />
            <span aria-hidden="true">{mobileNavOpen ? "Закрыть" : "Ещё"}</span>
          </Button>
        </nav>
      </main>
    </>
  );
}
