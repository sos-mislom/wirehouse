import { TicketStatus } from "./TicketStatus";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { registerNativeBackHandler } from "../../platform/native-back";
import { useWorkspace } from "../../app/WorkspaceContext";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { TenantChat } from "../tenants/TenantChat";
import { WorkerMeters } from "../operations/WorkerMeters";
import { ticketStatusOptions } from "../../projectData";
import { getSlaState } from "../../shared/format";
import { localDay } from "../../shared/calendar";
import { slaState } from "../../../../../packages/contracts/src/domain";
import { scheduleEvents, TicketSchedule } from "./TicketSchedule";
import { Button, IconButton, Select } from "../../ui";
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
    openTicketCount,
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
  const [workerView, setWorkerView] = useState("all");
  const [scheduleDay, setScheduleDay] = useState(() => localDay());
  const today = localDay();
  const scheduledToday = isWorker && workerView === "today"
    ? new Set(scheduleEvents(filteredTickets, today).map(event => event.ticket.id)) : null;
  const visibleTickets = scheduledToday ? filteredTickets.filter(ticket => scheduledToday.has(ticket.id))
    : isWorker && workerView === "overdue" ? filteredTickets.filter(ticket => slaState(ticket).state === "overdue")
    : filteredTickets;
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
      // Same rule as the menu badge: open tickets this role can see.
      count: openTicketCount,
    },
    ...(canCreate ? [{ id: "create", label: "Создать заявку" }] : []),
    ...(canReadings ? [{ id: "readings", label: "Показания" }] : []),
    ...(isWorker ? [{ id: "handovers", label: "Осмотры" }] : []),
    {
      id: "notifications",
      label: "Уведомления",
      count: overview.notifications.filter((item) => item.unread).length,
    },
    ...(isWorker ? [{ id: "messengers", label: "Чат" }] : []),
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
  const openTask = (id: string) => {
    listScroll.current = window.scrollY;
    openTicketDetail(id);
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const statusFilter = (
<ServiceStatusFilter
                value={ticketFilter}
                onChange={setTicketFilter}
                options={[
                  { value: "open", label: locale === "ru" ? "Открытые" : "Open" },
                  {
                    value: "all",
                    label: locale === "ru" ? "Все, включая закрытые" : "All, closed included",
                  },
                  ...ticketStatusOptions.map((status) => ({
                    value: status,
                    label: t.ticketStatuses[status],
                  })),
                ]}
              />
  );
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
          {isWorker && (
            <div className="service-task-views">
              <Select value={workerView} aria-label="Представление заданий" onChange={event => setWorkerView(event.target.value)}>
                <option value="all">Все задания</option>
                <option value="today">Сегодня</option>
                <option value="overdue">Просроченные</option>
                <option value="calendar">Календарь</option>
              </Select>
              {statusFilter}
            </div>
          )}
          {isWorker && workerView === "calendar" ? (
            <TicketSchedule events={scheduleEvents(filteredTickets, scheduleDay)} day={scheduleDay} setDay={setScheduleDay} onOpen={openTask} />
          ) : <Register
            title={isWorker ? "Мои задания" : "Мои заявки"}
            rows={visibleTickets}
            searchText={(ticket) =>
              `${ticket.number} ${ticket.title} ${ticket.propertyName ?? ""} ${ticket.unitNumber ?? ""}`
            }
            selectedId={selectedTicketId}
            onSelect={ticket => openTask(ticket.id)}
            empty={
              locale === "ru"
                ? isWorker
                  ? "Назначенных заданий нет."
                  : "Заявок пока нет."
                : isWorker
                  ? "No assigned tasks."
                  : "No requests yet."
            }
            filtersActive={ticketFilter !== (isWorker ? "open" : "all")}
            filters={isWorker ? undefined : statusFilter}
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
                        <TicketStatus ticket={ticket} locale={locale} />
                        {!getSlaState(ticket, locale).finished && (
                          <span
                            className={`status-pill status-pill--${getSlaState(ticket, locale).tone}`}
                          >
                            {getSlaState(ticket, locale).label}
                          </span>
                        )}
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
                  <TicketStatus ticket={ticket} locale={locale} />
                ),
              },
              {
                key: "deadline",
                label: "Срок",
                render: (ticket) => getSlaState(ticket, locale).label,
                optional: true,
              },
            ]}
          />}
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
            className={`mobile-primary-nav personal-primary-nav worker-primary-nav${canReadings ? " worker-primary-nav--four" : ""}`}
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
                <NavigationIcon name="readings" />
                <span>Показания</span>
              </Button>
            )}
            <Button
              variant="plain"
              aria-current={
                !serviceRecordId && activeView === "handovers"
                  ? "page"
                  : undefined
              }
              onClick={() => selectView("handovers")}
            >
              <NavigationIcon name="handovers" />
              <span>Осмотры</span>
            </Button>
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
              <span>Чат</span>
            </Button>
          </nav>,
          navHost,
        )}
    </section>
  );
}
