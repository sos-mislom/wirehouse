import { SystemStatus } from "../administration/SystemStatus";
import { lazy, useEffect } from "react";
import { warmRoutes } from "./warmRoutes";
import { canAccessManagerScreen } from "../../shared/manager-screen-access";
import { Agenda } from "../../Agenda";
import { requestBillingView } from "../billing/billing-view";
import { useWorkspace } from "../../app/WorkspaceContext";
import { Button } from "../../ui";
const loadOperations = () =>
  import("../operations/Operations").then((module) => ({
    default: module.Operations,
  }));
const Operations = lazy(loadOperations);

import { ManagerFormScreen } from "./ManagerFormScreen";

const ManagerDashboard = lazy(() =>
  import("../dashboard/ManagerDashboard").then((module) => ({
    default: module.ManagerDashboard,
  })),
);
const ManagerTenants = lazy(() =>
  import("../tenants/ManagerTenants").then((module) => ({
    default: module.ManagerTenants,
  })),
);
const ManagerTenantDetail = lazy(() =>
  import("../tenants/ManagerTenantDetail").then((module) => ({
    default: module.ManagerTenantDetail,
  })),
);
const loadManagerObjects = () =>
  import("../portfolio/ManagerObjects").then((module) => ({
    default: module.ManagerObjects,
  }));
const ManagerObjects = lazy(loadManagerObjects);
const ManagerObjectLaunch = lazy(() =>
  import("../portfolio/ManagerObjectLaunch").then((module) => ({
    default: module.ManagerObjectLaunch,
  })),
);
const ManagerUnits = lazy(() =>
  import("../portfolio/ManagerUnits").then((module) => ({
    default: module.ManagerUnits,
  })),
);
const ManagerUnitDetail = lazy(() =>
  import("../portfolio/ManagerUnitDetail").then((module) => ({
    default: module.ManagerUnitDetail,
  })),
);
const ManagerLeases = lazy(() =>
  import("../leases/ManagerLeases").then((module) => ({
    default: module.ManagerLeases,
  })),
);
const loadManagerBilling = () =>
  import("../billing/ManagerBilling").then((module) => ({
    default: module.ManagerBilling,
  }));
const ManagerBilling = lazy(loadManagerBilling);
const loadManagerTickets = () =>
  import("../tickets/ManagerTickets").then((module) => ({
    default: module.ManagerTickets,
  }));
const ManagerTickets = lazy(loadManagerTickets);
const ManagerTicketCreate = lazy(() =>
  import("../tickets/ManagerTicketCreate").then((module) => ({
    default: module.ManagerTicketCreate,
  })),
);
const loadManagerTicketDetail = () =>
  import("../tickets/ManagerTicketDetail").then((module) => ({
    default: module.ManagerTicketDetail,
  }));
const ManagerTicketDetail = lazy(loadManagerTicketDetail);
const loadManagerChat = () =>
  import("../chat/ManagerChat").then((module) => ({
    default: module.ManagerChat,
  }));
const ManagerChat = lazy(loadManagerChat);
const ManagerNotifications = lazy(() =>
  import("../dashboard/ManagerNotifications").then((module) => ({
    default: module.ManagerNotifications,
  })),
);
const ManagerStaff = lazy(() =>
  import("../administration/ManagerStaff").then((module) => ({
    default: module.ManagerStaff,
  })),
);
const ManagerStaffCreate = lazy(() =>
  import("../administration/ManagerStaffCreate").then((module) => ({
    default: module.ManagerStaffCreate,
  })),
);
const ManagerImport = lazy(() =>
  import("../imports/ManagerImport").then((module) => ({
    default: module.ManagerImport,
  })),
);
const ManagerProfile = lazy(() =>
  import("../administration/ManagerProfile").then((module) => ({
    default: module.ManagerProfile,
  })),
);
export function ManagerScreen() {
  const {
    managerScreen,
    session,
    overview,
    openTicketDetail,
    openManagerLeaseEdit,
    setManagerScreen,
    operationsRoute,
    setOperationsRoute,
    agendaRoute,
    setAgendaRoute,
    tickets,
    refreshWorkspace,
    openUnitDetail,
  } = useWorkspace();

  const accessible = canAccessManagerScreen(session.user, managerScreen, overview);
  const billingAllowed = canAccessManagerScreen(session.user, "billing", overview);
  useEffect(() => warmRoutes([
    [loadManagerTickets, loadManagerChat],
    [loadManagerTicketDetail, loadManagerObjects],
    billingAllowed ? [loadManagerBilling] : [],
    [loadOperations],
  ]), [billingAllowed]);
  useEffect(() => {
    if (!accessible) setManagerScreen("dashboard");
  }, [accessible, setManagerScreen]);
  if (!accessible) return <ManagerDashboard />;

  if (managerScreen === "agenda")
    return (
      <Agenda
        route={agendaRoute}
        onRouteChange={setAgendaRoute}
        token={session.token}
        properties={overview.properties}
        onTicket={openTicketDetail}
        onLease={(id) => {
          const lease = overview.leases.find((l) => l.id === id);
          if (lease) openManagerLeaseEdit(lease);
        }}
        onOperations={(target) => {
          setOperationsRoute(target);
          setManagerScreen("operations");
        }}
        onBilling={() => {
          requestBillingView(session.user.id, "invoices");
          setManagerScreen("billing");
        }}
      />
    );
  if (managerScreen === "operations")
    return (
      <Operations
        route={operationsRoute}
        onRouteChange={setOperationsRoute}
        token={session.token}
        user={session.user}
        overview={overview}
        tickets={tickets}
        onRefresh={refreshWorkspace}
        onUnit={openUnitDetail}
        onTicket={openTicketDetail}
      />
    );
  if (managerScreen === "dashboard") {
    return <ManagerDashboard />;
  }

  if (managerScreen === "tenants") {
    return <ManagerTenants />;
  }

  if (managerScreen === "tenant-detail") {
    return <ManagerTenantDetail />;
  }

  if (managerScreen === "tenant-add") {
    return <ManagerFormScreen screen={"tenant-add"} backScreen={"tenants"} />;
  }

  if (managerScreen === "objects") {
    return <ManagerObjects />;
  }

  if (managerScreen === "property-add") {
    return <ManagerFormScreen screen={"property-add"} backScreen={"objects"} />;
  }

  if (managerScreen === "object-launch") {
    return <ManagerObjectLaunch />;
  }

  if (managerScreen === "units") {
    return <ManagerUnits />;
  }

  if (managerScreen === "unit-detail") {
    return <ManagerUnitDetail />;
  }

  if (managerScreen === "unit-add") {
    return <ManagerFormScreen screen={"unit-add"} backScreen={"units"} />;
  }

  if (managerScreen === "leases") {
    return <ManagerLeases />;
  }

  if (managerScreen === "lease-add") {
    return <ManagerFormScreen screen={"lease-add"} backScreen={"leases"} />;
  }

  if (managerScreen === "billing") {
    return <ManagerBilling />;
  }

  if (managerScreen === "tickets") {
    return <ManagerTickets />;
  }

  if (managerScreen === "ticket-create") {
    return <ManagerTicketCreate />;
  }

  if (managerScreen === "ticket-detail") {
    return <ManagerTicketDetail />;
  }

  if (managerScreen === "chat") {
    return <ManagerChat />;
  }

  if (managerScreen === "notifications") {
    return <ManagerNotifications />;
  }

  if (managerScreen === "staff") {
    return <ManagerStaff />;
  }

  if (managerScreen === "staff-add") {
    return <ManagerStaffCreate />;
  }

  if (managerScreen === "import") {
    return <ManagerImport />;
  }

  if (managerScreen === "profile") return <ManagerProfile />;
  if (managerScreen === "system") return <SystemStatus />;

  // An unknown or outdated link used to open the profile without a word.
  return (
    <section className="mvp-page">
      <div className="empty-state ticket-not-found" role="status">
        <strong>Страница не найдена</strong>
        <p>Ссылка устарела или набрана с ошибкой.</p>
        <Button variant="primary" onClick={() => setManagerScreen("dashboard")}>
          На главную
        </Button>
      </div>
    </section>
  );
}
