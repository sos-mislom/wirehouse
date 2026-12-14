import { useOfflineReadErrorReset } from "../features/shell/useOfflineReadErrorReset";
import { PushPermissionCard } from "../features/shell/PushPermissionCard";
import { personalIdentityCaption } from "../shared/format";
import { DismissibleMessage } from "../ui";
import { lazy, Suspense, useEffect, useState } from "react";
import { hasPermission } from "../../../../packages/contracts/src/permissions";
import { LoginPage } from "../features/auth/LoginPage";
import { isRoleAllowedInApp } from "../mobile-product";
import { usePushNotifications } from "../platform/push";
import { useClientDiagnostics } from "../platform/client-diagnostics";
import { DocumentPanel } from "../features/leases/DocumentPanel";
import { ManagerShell } from "../features/shell/ManagerShell";
import { OfflineBanner } from "../features/shell/OfflineBanner";
import { OutboxBanner } from "../features/shell/OutboxBanner";
import { QUEUED_MESSAGE } from "../platform/outbox";
import { Section } from "../features/shell/Section";
import { Button, IconButton } from "../ui";
import { SidePanelPlacementProvider } from "../ui/SidePanel";
import { AccountMenu } from "../features/shell/AccountMenu";
import { RoleAvatar } from "../ui/RoleAvatar";
import { NavigationIcon } from "../features/shell/NavigationIcon";
import { useWorkspaceContext } from "./WorkspaceContext";
import "./personal-shell.css";
import { DocumentRegistry } from "../features/business/DocumentRegistry";
import { AnnouncementDetail } from "../features/operations/AnnouncementDetail";
const HandoverDetail = lazy(()=>import("../features/handovers/HandoverDetail").then(module=>({default:module.HandoverDetail})));

export function NotificationDocumentTarget() {
  const {
    documentNotification,
    setDocumentNotification,
    announcementNotification,
    setAnnouncementNotification,
    handoverNotification,
    setHandoverNotification,
    session,
  } = useWorkspaceContext();
  return (
    <>
      {session && handoverNotification && (
        <Suspense fallback={<p role="status">Открываем осмотр…</p>}>
          <HandoverDetail key={session.user.id+":"+handoverNotification.requestId} id={handoverNotification.id}
            canWrite={["admin","manager"].includes(session.user.role) && hasPermission(session.user,"portfolio.write")}
            onClose={()=>setHandoverNotification(null)} onChanged={()=>{}}/>
        </Suspense>
      )}
      {documentNotification && (
        <DocumentRegistry
          targetOnly
          targetDocumentId={documentNotification.id}
          targetRequestId={documentNotification.requestId}
          onTargetClose={() => setDocumentNotification(null)}
        />
      )}
      {session && announcementNotification && (
        <AnnouncementDetail
          key={`${session.user.id}:${announcementNotification.requestId}`}
          token={session.token}
          id={announcementNotification.id}
          onClose={() => setAnnouncementNotification(null)}
        />
      )}
    </>
  );
}
export function WorkspaceRouter() {
  const [accountCloseRequest, setAccountCloseRequest] = useState(0);
  const [compactPanels, setCompactPanels] = useState(
    () => window.matchMedia("(max-width: 1080px)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(max-width: 1080px)");
    const update = () => setCompactPanels(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const {
    bootstrapping,
    t,
    isManagerShell,
    productBrand,
    mobileNavOpen,
    setMobileNavOpen,
    visibleSections,
    activeWorkspaceSection,
    setSelectedSection,
    openTicketCount,
    isTenant,
    overview,
    session,
    selectedProperty,
    handleLogout,
    sectionTitle,
    error,
    setError,
    notice,
    setNotice,
    locale,
    openNotificationTarget,
    openNotification,
    refreshWorkspace,
    tickets,
  } = useWorkspaceContext();
  useOfflineReadErrorReset(error, setError);
  useClientDiagnostics(
    session && overview && isRoleAllowedInApp(session.user.role)
      ? session.token
      : undefined,
  );
  usePushNotifications(
    session && overview && isRoleAllowedInApp(session.user.role)
      ? session.token
      : undefined,
    (target) => {
      setAccountCloseRequest((value) => value + 1);
      setMobileNavOpen(false);
      if (target.inboxItem)
        void openNotification({
          ...target.inboxItem,
          type: target.inboxItem.type ?? target.type,
        });
      else openNotificationTarget(target);
      void refreshWorkspace();
    },
    () => void refreshWorkspace(),
  );
  if (bootstrapping) {
    // The outline of the workspace instead of a blank page with a line of text.
    return (
      <main className="loading-shell" aria-busy="true">
        <span className="ui-sr-only" role="status">{t.loading}</span>
        <div className="loading-shell__frame" aria-hidden="true">
          <i className="ui-skeleton loading-shell__nav" />
          <div className="loading-shell__page">
            <i className="ui-skeleton loading-shell__title" />
            <i className="ui-skeleton" /><i className="ui-skeleton" /><i className="ui-skeleton" />
            <i className="ui-skeleton loading-shell__short" />
          </div>
        </div>
      </main>
    );
  }
  if (!session || !overview) return <LoginPage />;
  if (!isRoleAllowedInApp(session.user.role))
    return (
      <main className="loading-shell">
        <p>
          Эта учетная запись не используется в мобильном приложении. Войдите
          через веб-версию.
        </p>
        <Button onClick={handleLogout}>Выйти</Button>
      </main>
    );
  if (isManagerShell) {
    return (
      <>
        <ManagerShell accountCloseRequest={accountCloseRequest} />
        <NotificationDocumentTarget />
      </>
    );
  }
  const identityCaption = personalIdentityCaption(t.roles[session.user.role], session.user.role, overview);
  const sectionIcons = {
    overview: "dashboard",
    portfolio: "objects",
    leases: "leases",
    service: "tickets",
    chat: "chat",
    admin: "staff",
  } as const;
  const sectionLabel = (section: (typeof visibleSections)[number]) =>
    locale !== "ru"
      ? t.nav[section]
      : section === "service"
        ? isTenant
          ? "Заявки"
          : "Задания"
        : section === "leases"
          ? "Аренда"
          : t.nav[section];
  const hasWorkerNav = session.user.role === "worker";
  const hasPersonalNav = hasWorkerNav || visibleSections.length > 1;
  return (
    <SidePanelPlacementProvider value={compactPanels ? "bottom" : "side"}>
      <NotificationDocumentTarget />
      <main
        className="workspace-shell personal-shell"
        data-workspace-role={session.user.role}
        data-workspace-section={activeWorkspaceSection}
        data-personal-nav={hasPersonalNav || undefined}
      >
        <header className="mobile-app-bar">
          {activeWorkspaceSection === "service" && (
            <span id="personal-service-back" />
          )}
          <h1>
            <span className="personal-header-title-fallback">
              {sectionTitle}
            </span>
            {activeWorkspaceSection === "service" && (
              <span id="personal-service-title" />
            )}
          </h1>
          {activeWorkspaceSection === "service" && (
            <span id="personal-service-header-actions" />
          )}
          {compactPanels && <AccountMenu closeRequest={accountCloseRequest} />}
        </header>
        <aside id="workspace-navigation" className="sidebar">
          <div className="sidebar-brand">
            <strong>{productBrand.name}</strong>
            <span>{productBrand.subtitle}</span>
          </div>

          <nav className="sidebar-nav" aria-label="Разделы приложения">
            {visibleSections.map((section) => (
              <Button
                variant="plain"
                className={
                  activeWorkspaceSection === section
                    ? "nav-button nav-button--active"
                    : "nav-button"
                }
                key={section}
                aria-current={
                  activeWorkspaceSection === section ? "page" : undefined
                }
                onClick={() => {
                  setSelectedSection(section);
                  setMobileNavOpen(false);
                }}
                type="button"
              >
                <NavigationIcon name={sectionIcons[section]} />
                <span>{sectionLabel(section)}</span>
                {section === "service" ? (
                  <small>{openTicketCount}</small>
                ) : null}
                {section === "leases" ? (
                  <small>
                    {isTenant
                      ? overview.leases.length
                      : overview.expiringLeaseCount}
                  </small>
                ) : null}
              </Button>
            ))}
          </nav>

          <div className="sidebar-footer personal-account">
            <AccountMenu
              closeRequest={accountCloseRequest}
              sidebarIdentity={
                <>
                  <RoleAvatar role={session.user.role} size={32} />
                  <span className="personal-account__identity">
                    <strong>{session.user.fullName}</strong>
                    <small>{identityCaption}</small>
                  </span>
                </>
              }
            />
            <IconButton label={t.topbar.logout} onClick={handleLogout}>
              <NavigationIcon name="logout" />
            </IconButton>
          </div>
          <Button className="personal-signout" onClick={handleLogout}>
            <NavigationIcon name="logout" />
            {locale === "ru" ? "Выйти из аккаунта" : "Sign out"}
          </Button>
        </aside>

        <section className="workspace-main" inert={mobileNavOpen || undefined}>
          {activeWorkspaceSection !== "service" && (
            <header className="ui-page-header">
              <h1>{sectionTitle}</h1>
            </header>
          )}

          <OfflineBanner />
          <PushPermissionCard />
          <OutboxBanner
            token={session.token}
            ticketNumber={(id) =>
              tickets.find((ticket) => ticket.id === id)?.number
            }
          />
          {error && error !== QUEUED_MESSAGE ? (
            <DismissibleMessage message={error} className="banner banner--error" role="alert" onDismiss={() => setError("")} />
          ) : null}
          {notice ? (
            <DismissibleMessage message={notice} className="banner banner--notice" role="status" onDismiss={() => setNotice("")} />
          ) : null}
          {<DocumentPanel />}

          {<Section />}
        </section>
        {hasWorkerNav && (
          <div id="personal-worker-nav" inert={mobileNavOpen || undefined} />
        )}
        {!hasWorkerNav && hasPersonalNav && (
          <nav
            className="mobile-primary-nav personal-primary-nav"
            aria-label="Быстрые переходы"
            inert={mobileNavOpen || undefined}
          >
            {visibleSections.map((section) => (
              <Button
                key={section}
                variant="plain"
                type="button"
                aria-current={
                  activeWorkspaceSection === section ? "page" : undefined
                }
                onClick={() => {
                  setSelectedSection(section);
                  setMobileNavOpen(false);
                }}
              >
                <span className="personal-primary-nav__icon">
                  <NavigationIcon name={sectionIcons[section]} />
                  {section === "service" && openTicketCount > 0 && (
                    <small>{openTicketCount}</small>
                  )}
                </span>
                <span>{sectionLabel(section)}</span>
              </Button>
            ))}
          </nav>
        )}
      </main>
    </SidePanelPlacementProvider>
  );
}
