import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { registerNativeBackHandler } from "../../platform/native-back";
import { useWorkspace } from "../../app/WorkspaceContext";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { TenantChat } from "../tenants/TenantChat";
import { WorkerMeters } from "../operations/WorkerMeters";
import { ticketStatusOptions } from "../../projectData";
import { getSlaState, getTicketStatusLabel } from "../../shared/format";
import { Button, IconButton } from "../../ui";
import { ServiceStatusFilter } from "./ServiceStatusFilter";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { NavigationIcon } from "../shell/NavigationIcon";
import { Register } from "../business/Register";
import { ActionIcon } from "../business/ActionIcon";
import { TicketRecord } from "./ManagerTicketDetail";
import { TicketCreateFields } from "./TicketCreateFields";
import { NotificationList } from "../dashboard/NotificationList";
import { NotificationSettingsControls } from "../dashboard/NotificationSettings";
import { WorkspaceHeaderActions } from "../../ui/WorkspaceHeaderActions";
import { HandoverWorkspace } from "../handovers/HandoverWorkspace";
import "./workspace.css";
import "./mobile-service.css";
import "../../ui/personal-register.css";

type ServiceView =
  "list" | "create" | "readings" | "messengers" | "notifications" | "handovers";
export function Service() {
  const {
    isWorker,
    session,
    t,
    handleCreateTicket,
    locale,
    busyAction,
    setTicketFilter,
    ticketFilter,
    filteredTickets,
    selectedTicketId,
    setSelectedTicketId,
    tickets,
    overview,
    serviceRecordId,
    setServiceRecordId,
    readingNotification,
    openTicketDetail,
    setWorkerChatVisible,
  } = useWorkspace();
  const key = `wirehouse.service.view.v2:${session.user.id}`;
  const listScroll = useRef(0);
  const [navHost, setNavHost] = useState<HTMLElement | null>(null);
  const [headerHost, setHeaderHost] = useState<HTMLElement | null>(null);
  const [titleHost, setTitleHost] = useState<HTMLElement | null>(null);
  const [backHost, setBackHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setNavHost(
      isWorker ? document.getElementById("personal-worker-nav") : null,
    );
    setHeaderHost(document.getElementById("personal-service-header-actions"));
    setTitleHost(document.getElementById("personal-service-title"));
    setBackHost(document.getElementById("personal-service-back"));
  }, [isWorker]);
  const [view, setView] = useState<ServiceView>(() => {
    try {
      const saved = sessionStorage.getItem(key) as ServiceView;
      return saved === "notifications" &&
        window.matchMedia("(max-width: 760px)").matches
        ? "list"
        : saved || "list";
    } catch {
      return "list";
    }
  });
  const canCreate = !isWorker && hasPermission(session.user, "tickets.write");
  const canReadings =
    isWorker && hasPermission(session.user, "readings.submit");
  const items = [
    {
      id: "list",
      label: isWorker ? "Задания" : "Мои заявки",
      count: filteredTickets.length,
    },
    ...(canCreate ? [{ id: "create", label: "Создать заявку" }] : []),
    ...(canReadings ? [{ id: "readings", label: "Показания" }] : []),
    ...(isWorker ? [{ id: "handovers", label: "Осмотры" }] : []),
    {
      id: "notifications",
      label: "Уведомления",
      count: overview.notifications.filter((item) => item.unread).length,
    },
    ...(isWorker ? [{ id: "messengers", label: "Связь" }] : []),
  ];
  const activeView = items.some((item) => item.id === view) ? view : "list";
  useEffect(() => {
    setWorkerChatVisible(isWorker && activeView === "messengers" && !serviceRecordId);
    return () => setWorkerChatVisible(false);
  }, [isWorker, activeView, serviceRecordId, setWorkerChatVisible]);
  useEffect(() => {
    if (readingNotification && canReadings) setView("readings");
  }, [readingNotification?.requestId, canReadings]);
  useEffect(() => {
    try {
      sessionStorage.setItem(key, activeView);
    } catch {
      /* Selection still works without browser storage. */
    }
  }, [key, activeView]);
  const record = tickets.find((ticket) => ticket.id === serviceRecordId);
  useEffect(() => {
    if (record && record.id !== selectedTicketId)
      setSelectedTicketId(record.id);
  }, [record?.id, selectedTicketId, setSelectedTicketId]);
  const backToList = () => {
    setServiceRecordId("");
    setView("list");
    requestAnimationFrame(() =>
      window.scrollTo({ top: listScroll.current, behavior: "instant" }),
    );
  };
  useEffect(() => {
    if (!serviceRecordId && activeView === "list") return;
    return registerNativeBackHandler(() => {
      backToList();
      return true;
    }, 10);
  }, [serviceRecordId, activeView]);
  const prefix = `service-${session.user.id}`;
  const selectView = (id: ServiceView) => {
    if (id === "list") backToList();
    else {
      setServiceRecordId("");
      setView(id);
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  };
  const panel = (id: ServiceView) => ({
    id: `${prefix}-panel-${id}`,
    role: "tabpanel" as const,
    "aria-labelledby": `${prefix}-tab-${id}`,
    hidden: activeView !== id,
    tabIndex: 0,
  });
  return (
    <section
      className={`mvp-page service-workspace${isWorker ? " service-workspace--worker" : ""}`}
    >
      <div hidden={Boolean(serviceRecordId)}>
        <div className="service-desktop-navigation">
          <WorkspaceTabs
            idPrefix={prefix}
            label="Мои заявки: разделы"
            items={items}
            value={activeView}
            onChange={(id) => {
              setView(id as ServiceView);
              window.scrollTo({ top: 0, behavior: "instant" });
            }}
          />
        </div>
        <section
          {...panel("list")}
          className="workspace-surface service-list-panel personal-register"
        >
          <Register
            title={isWorker ? "Мои задания" : "Мои заявки"}
            action={isWorker && <Button onClick={()=>selectView("handovers")}>Осмотры помещений</Button>}
            rows={filteredTickets}
            searchText={(ticket) =>
              `${ticket.number} ${ticket.title} ${ticket.propertyName ?? ""} ${ticket.unitNumber ?? ""}`
            }
            selectedId={selectedTicketId}
            onSelect={(ticket) => {
              listScroll.current = window.scrollY;
              openTicketDetail(ticket.id);
              window.scrollTo({ top: 0, behavior: "instant" });
            }}
            empty={
              locale === "ru"
                ? isWorker
                  ? "Назначенных заданий нет."
                  : "Заявок пока нет."
                : isWorker
                  ? "No assigned tasks."
                  : "No requests yet."
            }
            filtersActive={ticketFilter !== "all"}
            filters={
              <ServiceStatusFilter
                value={ticketFilter}
                onChange={setTicketFilter}
                options={[
                  {
                    value: "all",
                    label: locale === "ru" ? "Все статусы" : "All",
                  },
                  ...ticketStatusOptions.map((status) => ({
                    value: status,
                    label: t.ticketStatuses[status],
                  })),
                ]}
              />
            }
            columns={[
              {
                key: "ticket",
                label: "Заявка",
                render: (ticket) => (
                  <div className="service-ticket-title">
                    <small>{ticket.number}</small>
                    <strong>{ticket.title}</strong>
                    <div className="service-ticket-mobile-summary">
                      <span>
                        {ticket.unitNumber
                          ? `Помещение ${ticket.unitNumber}`
                          : "Помещение не указано"}
                        {ticket.propertyName ? ` · ${ticket.propertyName}` : ""}
                      </span>
                      <div className="service-ticket-mobile-status">
                        <span
                          className={`status-pill status-pill--${ticket.status}`}
                        >
                          {getTicketStatusLabel(ticket.status, locale)}
                        </span>
                        <span
                          className={`status-pill status-pill--${getSlaState(ticket, locale).tone}`}
                        >
                          {getSlaState(ticket, locale).label}
                        </span>
                      </div>
                    </div>
                  </div>
                ),
              },
              {
                key: "location",
                label: "Объект / помещение",
                render: (ticket) =>
                  `${ticket.propertyName ?? "—"} · ${ticket.unitNumber ?? "—"}`,
                optional: true,
              },
              {
                key: "status",
                label: "Статус",
                render: (ticket) => (
                  <span className={`status-pill status-pill--${ticket.status}`}>
                    {getTicketStatusLabel(ticket.status, locale)}
                  </span>
                ),
              },
              {
                key: "deadline",
                label: "Срок",
                render: (ticket) => getSlaState(ticket, locale).label,
                optional: true,
              },
            ]}
          />
        </section>
        {canCreate && (
          <section
            {...panel("create")}
            className="workspace-surface service-create-panel"
          >
            <h3>{t.sections.ticketCreate}</h3>
            <form className="ticket-create-form" onSubmit={handleCreateTicket}>
              <TicketCreateFields showChecklist />
              <div className="ui-actions ticket-create-actions">
                <Button
                  variant="primary"
                  className="primary-button"
                  disabled={busyAction === "ticket-create"}
                  type="submit"
                >
                  {t.actions.create}
                </Button>
              </div>
            </form>
          </section>
        )}
        {canReadings && (
          <section {...panel("readings")}>
            <WorkerMeters token={session.token} userId={session.user.id} />
          </section>
        )}
        {isWorker && activeView === "handovers" && <section {...panel("handovers")}><HandoverWorkspace/></section>}
        {isWorker && (
          <section {...panel("messengers")} className="service-conversations">
            {activeView === "messengers" && <TenantChat />}
          </section>
        )}
        {
          <section
            {...panel("notifications")}
            className="service-notifications"
          >
            <WorkspaceHeaderActions><NotificationSettingsControls /></WorkspaceHeaderActions>
            <NotificationList />
          </section>
        }
      </div>
      {serviceRecordId &&
        (record ? (
          selectedTicketId === record.id ? (
            <TicketRecord
              key={`${session.user.id}:${record.id}`}
              ticket={record}
              onBack={backToList}
            />
          ) : (
            <p role="status">Открываем заявку…</p>
          )
        ) : (
          <section className="workspace-surface">
            <p role="alert">
              Заявка недоступна. Вернитесь к списку своих заявок.
            </p>
            <IconButton label="Вернуться к моим заявкам" onClick={backToList}>
              <ActionIcon name="back" />
            </IconButton>
          </section>
        ))}
      {titleHost &&
        createPortal(
          <span>
            {serviceRecordId
              ? isWorker
                ? "Задание"
                : "Заявка"
              : items.find((item) => item.id === activeView)?.label}
          </span>,
          titleHost,
        )}
      {canCreate &&
        activeView === "list" &&
        !serviceRecordId &&
        headerHost &&
        createPortal(
          <IconButton
            label="Создать заявку"
            onClick={() => selectView("create")}
          >
            <ActionIcon name="plus" />
          </IconButton>,
          headerHost,
        )}
      {(activeView === "create" || activeView === "handovers") &&
        !serviceRecordId &&
        backHost &&
        createPortal(
          <IconButton label="Вернуться к моим заявкам" onClick={backToList}>
            <ActionIcon name="back" />
          </IconButton>,
          backHost,
        )}
      {isWorker &&
        navHost &&
        createPortal(
          <nav
            className={`mobile-primary-nav personal-primary-nav worker-primary-nav${canReadings ? "" : " worker-primary-nav--two"}`}
            aria-label="Разделы сотрудника"
          >
            <Button
              variant="plain"
              aria-current={
                serviceRecordId || activeView === "list" ? "page" : undefined
              }
              onClick={() => selectView("list")}
            >
              <NavigationIcon name="tickets" />
              <span>Задания</span>
            </Button>
            {canReadings && (
              <Button
                variant="plain"
                aria-current={
                  !serviceRecordId && activeView === "readings"
                    ? "page"
                    : undefined
                }
                onClick={() => selectView("readings")}
              >
                <NavigationIcon name="agenda" />
                <span>Показания</span>
              </Button>
            )}
            <Button
              variant="plain"
              aria-current={
                !serviceRecordId && activeView === "messengers"
                  ? "page"
                  : undefined
              }
              onClick={() => selectView("messengers")}
            >
              <NavigationIcon name="chat" />
              <span>Связь</span>
            </Button>
          </nav>,
          navHost,
        )}
    </section>
  );
}
