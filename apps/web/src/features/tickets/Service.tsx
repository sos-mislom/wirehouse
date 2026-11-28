import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { registerNativeBackHandler } from "../../platform/native-back";
import { useWorkspace } from "../../app/WorkspaceContext";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { BotLinkPanel } from "../../MessengerButtons";
import { WorkerMeters } from "../operations/WorkerMeters";
import { ticketStatusOptions } from "../../projectData";
import {
  formatDateTime,
  getSlaState,
  getTicketStatusLabel,
} from "../../shared/format";
import { type TicketFilter } from "../../shared/types";
import { Button, IconButton } from "../../ui";
import { ServiceStatusFilter } from "./ServiceStatusFilter";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { SidePanel } from "../../ui/SidePanel";
import { NavigationIcon } from "../shell/NavigationIcon";
import { Register } from "../business/Register";
import { ActionIcon } from "../business/ActionIcon";
import { TicketRecord } from "./ManagerTicketDetail";
import { TicketCreateFields } from "./TicketCreateFields";
import "./workspace.css";
import "./mobile-service.css";

type ServiceView =
  "list" | "create" | "readings" | "messengers" | "notifications";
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
    ui,
    overview,
    openNotification,
    serviceRecordId,
    setServiceRecordId,
    openTicketDetail,
    setMobileNavOpen,
  } = useWorkspace();
  const key = `wirehouse.service.view.v2:${session.user.id}`;
  const listScroll = useRef(0);
  const [navHost, setNavHost] = useState<HTMLElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (isWorker) setNavHost(document.getElementById("personal-worker-nav"));
  }, [isWorker]);
  const [view, setView] = useState<ServiceView>(() => {
    try {
      return (sessionStorage.getItem(key) as ServiceView) || "list";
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
    {
      id: "notifications",
      label: "Уведомления",
      count: overview.notifications.filter((item) => item.unread).length,
    },
    ...(isWorker ? [{ id: "messengers", label: "Связь" }] : []),
  ];
  const activeView = items.some((item) => item.id === view) ? view : "list";
  const unreadCount = overview.notifications.filter(
    (item) => item.unread,
  ).length;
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
    setMoreOpen(false);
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
        <div className={isWorker ? "service-desktop-navigation" : undefined}>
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
          className="workspace-surface service-list-panel"
        >
          <Register
            title={isWorker ? "Мои задания" : "Мои заявки"}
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
            action={
              canCreate ? (
                <IconButton
                  label="Создать заявку"
                  onClick={() => setView("create")}
                >
                  <ActionIcon name="plus" />
                </IconButton>
              ) : undefined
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
        {isWorker && (
          <section {...panel("messengers")} className="workspace-surface">
            <BotLinkPanel token={session.token} />
          </section>
        )}
        {
          <section
            {...panel("notifications")}
            className="workspace-surface service-notifications"
          >
            <h3>{ui.notifications}</h3>
            <div className="notification-stack">
              {overview.notifications.length > 0 ? (
                overview.notifications.map((item) => (
                  <Button
                    variant="plain"
                    className={`notification-card notification-card--${item.tone}`}
                    key={item.id}
                    onClick={() => void openNotification(item)}
                    type="button"
                  >
                    <div className="notification-card-top">
                      <span className="notification-dot" />
                      <strong>{item.title}</strong>
                    </div>
                    <p>{item.message}</p>
                    <small>
                      {formatDateTime(item.createdAt, locale)} ·{" "}
                      {item.unread ? "Не прочитано" : "Прочитано"}
                    </small>
                  </Button>
                ))
              ) : (
                <div className="empty-state">{ui.noNotifications}</div>
              )}
            </div>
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
      {isWorker &&
        navHost &&
        createPortal(
          <nav
            className="mobile-primary-nav personal-primary-nav worker-primary-nav"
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
            <Button
              variant="plain"
              aria-current={
                !serviceRecordId &&
                activeView === (canReadings ? "readings" : "notifications")
                  ? "page"
                  : undefined
              }
              onClick={() =>
                selectView(canReadings ? "readings" : "notifications")
              }
            >
              <NavigationIcon name={canReadings ? "agenda" : "notifications"} />
              <span>{canReadings ? "Показания" : "Уведомления"}</span>
            </Button>
            <Button
              variant="plain"
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              aria-current={
                !serviceRecordId &&
                (activeView === "messengers" ||
                  (canReadings && activeView === "notifications"))
                  ? "page"
                  : undefined
              }
              onClick={() => setMoreOpen(true)}
            >
              <span className="personal-primary-nav__icon">
                <ActionIcon name="more" />
                {unreadCount > 0 && (
                  <small>{unreadCount > 99 ? "99+" : unreadCount}</small>
                )}
              </span>
              <span>Ещё</span>
            </Button>
          </nav>,
          navHost,
        )}
      {isWorker && moreOpen && (
        <SidePanel
          title="Ещё"
          placement="bottom"
          onClose={() => setMoreOpen(false)}
        >
          <nav
            className="worker-more-menu"
            aria-label="Другие разделы сотрудника"
          >
            <Button variant="plain" onClick={() => selectView("notifications")}>
              <NavigationIcon name="notifications" />
              <span>Уведомления</span>
              {unreadCount > 0 && <small>{unreadCount}</small>}
              <NavigationIcon name="forward" />
            </Button>
            <Button variant="plain" onClick={() => selectView("messengers")}>
              <NavigationIcon name="chat" />
              <span>Связь</span>
              <NavigationIcon name="forward" />
            </Button>
            <Button
              variant="plain"
              onClick={() => {
                setMoreOpen(false);
                setMobileNavOpen(true);
              }}
            >
              <NavigationIcon name="profile" />
              <span>Профиль</span>
              <NavigationIcon name="forward" />
            </Button>
          </nav>
        </SidePanel>
      )}
    </section>
  );
}
