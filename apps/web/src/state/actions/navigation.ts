import { apiRequest } from "../../api/client";
import {
  type ManagerScreen,
  type NotificationItem,
  type Section,
} from "../../shared/types";
import type { WorkspaceBase } from "../types";
import type { useDataActions } from "./data";
import { ticketOriginForOpen } from "../../shared/ticket-route";
import { requestBillingView } from "../../features/billing/billing-view";
export function useNavigationActions(
  deps: Pick<
    WorkspaceBase,
    | "selectedSection"
    | "setSelectedSection"
    | "selectedPropertyId"
    | "setSelectedPropertyId"
    | "setManagerScreen"
    | "managerScreen"
    | "ticketFrom"
    | "setTicketFrom"
    | "overview"
    | "setSelectedTenantId"
    | "setTenantDetailTab"
    | "setSelectedUnitId"
    | "setSelectedTicketId"
    | "setServiceRecordId"
    | "setReadingNotification"
    | "setAccountingNotification"
    | "setDocumentNotification"
    | 'setAnnouncementNotification'
    | "setHandoverNotification"
    | "setTicketNotification"
    | "setOperationsRoute"
    | "isManagerShell"
    | "session"
    | "setOverview"
    | "setError"
  > &
    Pick<ReturnType<typeof useDataActions>, "refreshWorkspace">,
) {
  const {
    selectedSection,
    setSelectedSection,
    selectedPropertyId,
    setSelectedPropertyId,
    setManagerScreen,
    managerScreen,
    ticketFrom,
    setTicketFrom,
    overview,
    setSelectedTenantId,
    setTenantDetailTab,
    setSelectedUnitId,
    setSelectedTicketId,
    setServiceRecordId,
    setReadingNotification,
    setAccountingNotification,
    setDocumentNotification,
    setAnnouncementNotification,
    setHandoverNotification,
    setTicketNotification,
    setOperationsRoute,
    isManagerShell,
    session,
    setOverview,
    setError,
    refreshWorkspace,
  } = deps;
  const handlePropertySelect = (propertyId: string, nextSection?: Section) => {
    if (nextSection && nextSection !== selectedSection) {
      setSelectedSection(nextSection);
    }

    if (propertyId !== selectedPropertyId) {
      setSelectedPropertyId(propertyId);
    }
  };

  const handleManagerPropertySelect = (
    propertyId: string,
    nextScreen?: ManagerScreen,
  ) => {
    if (propertyId !== selectedPropertyId) {
      setSelectedPropertyId(propertyId);
    }

    if (nextScreen) {
      setManagerScreen(nextScreen);
    }
  };

  const openTenantDetail = (tenantId: string) => {
    const lease = overview?.leases.find((l) => l.tenantId === tenantId);
    const unit = overview?.units.find((u) => u.id === lease?.unitId);
    if (unit) setSelectedPropertyId(unit.propertyId);
    setSelectedTenantId(tenantId);
    setTenantDetailTab("info");
    setManagerScreen("tenant-detail");
  };

  const openUnitDetail = (unitId: string) => {
    const unit = overview?.units.find((u) => u.id === unitId);
    if (unit) setSelectedPropertyId(unit.propertyId);
    setSelectedUnitId(unitId);
    setManagerScreen("unit-detail");
  };

  const openTicketDetail = (ticketId: string) => {
    setHandoverNotification(null);
    setReadingNotification(null);
    setAccountingNotification(null);
    setDocumentNotification(null);
    setTicketNotification(null);
    setSelectedTicketId(ticketId);
    if (isManagerShell) {
      setTicketFrom(ticketOriginForOpen(managerScreen, ticketFrom));
      setManagerScreen("ticket-detail");
      return;
    }

    setServiceRecordId(ticketId);
    setSelectedSection("service");
  };

  const openNotificationTarget = (
    item: Pick<NotificationItem, "entityType" | "entityId" | "type"> &
      Partial<Pick<NotificationItem, "message" | "createdAt">> & {handoverId?:string|null},
  ) => {
    if (item.entityType==="lease" && item.handoverId && ["handover_scheduled","handover_ready"].includes(item.type ?? "")) {
      setDocumentNotification(null);
      setAnnouncementNotification(null);
      setHandoverNotification({id:item.handoverId,requestId:crypto.randomUUID()});
      return;
    }
    setHandoverNotification(null);
    if (item.entityType === "account_statement" && item.entityId) {
      setReadingNotification(null);
      setTicketNotification(null);
      setDocumentNotification(null);
      setAccountingNotification({ id: item.entityId, requestId: crypto.randomUUID() });
      if (isManagerShell) {
        requestBillingView(session!.user.id, "accounts");
        setManagerScreen("billing");
      } else setSelectedSection("leases");
      return;
    }
    if (item.entityType === "document" && item.entityId) {
      setDocumentNotification({ id: item.entityId, requestId: crypto.randomUUID() });
      return;
    }
    if(item.entityType==='announcement' && item.entityId){setAnnouncementNotification({id:item.entityId,requestId:crypto.randomUUID()});return;}
    if (item.entityType === "ticket" && item.entityId) {
      openTicketDetail(item.entityId);
      setTicketNotification({
        id: item.entityId,
        view: item.type === "ticket_comment_added" ? "discussion" : "work",
        requestId: crypto.randomUUID(),
        message: item.message,
        createdAt: item.createdAt,
      });
      return;
    }
    if (item.entityType === "reading_submission" && item.entityId) {
      setAccountingNotification(null);
      setDocumentNotification(null);
      setTicketNotification(null);
      setServiceRecordId("");
      setReadingNotification({
        id: item.entityId,
        requestId: crypto.randomUUID(),
      });
      if (isManagerShell) {
        setOperationsRoute((current) => ({
          ...current,
          tab: "meters",
          recordId: "",
          propertyId: "",
        }));
        setManagerScreen("operations");
      } else {
        setSelectedSection(
          session?.user.role === "worker" ? "service" : "leases",
        );
      }
      return;
    }
    if (item.entityType === "lease") {
      if (isManagerShell) setManagerScreen("leases");
      else setSelectedSection("leases");
      return;
    }
    if (item.entityType === "unit" && item.entityId) {
      if (isManagerShell) openUnitDetail(item.entityId);
      else setSelectedSection("portfolio");
      return;
    }
    if (isManagerShell) setManagerScreen("dashboard");
  };

  const openNotification = async (item: NotificationItem) => {
    // Open the record immediately; marking it read may wait for the network.
    openNotificationTarget(item);
    if (session && item.unread) {
      setOverview((current) =>
        current
          ? {
              ...current,
              notifications: current.notifications.map((notification) =>
                notification.id === item.id
                  ? { ...notification, unread: false }
                  : notification,
              ),
            }
          : current,
      );
      try {
        await apiRequest(`/api/notifications/${item.id}/read`, {
          method: "POST",
          token: session.token,
        });
      } catch {
        // Navigation should still work if a delivery was already read elsewhere.
      }
    }
  };

  const markAllNotificationsRead = () =>
    markNotificationsRead(overview?.notifications ?? []);
  /** Mark several deliveries read at once (all, or a collapsed group). */
  const markNotificationsRead = async (items: NotificationItem[]) => {
    if (!session || !overview) {
      return;
    }

    const unread = items.filter((item) => item.unread);
    if (unread.length === 0) {
      return;
    }
    const ids = new Set(unread.map((item) => item.id));

    setOverview((current) =>
      current
        ? {
            ...current,
            notifications: current.notifications.map((notification) =>
              ids.has(notification.id)
                ? { ...notification, unread: false }
                : notification,
            ),
          }
        : current,
    );

    const results = await Promise.allSettled(
      unread.map((item) =>
        apiRequest(`/api/notifications/${item.id}/read`, {
          method: "POST",
          token: session.token,
        }),
      ),
    );
    if (results.some((result) => result.status === "rejected")) {
      setError("Часть уведомлений не удалось отметить. Попробуйте ещё раз.");
      await refreshWorkspace();
    }
  };
  return {
    handlePropertySelect,
    handleManagerPropertySelect,
    openTenantDetail,
    openUnitDetail,
    openTicketDetail,
    openNotificationTarget,
    openNotification,
    markAllNotificationsRead,
    markNotificationsRead,
  };
}
