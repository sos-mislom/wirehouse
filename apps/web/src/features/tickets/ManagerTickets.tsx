import { TicketStatus } from "./TicketStatus";
import { useWorkspace } from "../../app/WorkspaceContext";
import { useState } from "react";
import { useTicketFilters } from "./useTicketFilters";
import { scheduleEvents, TicketSchedule } from "./TicketSchedule";
import { DispatchWorkspace } from "../business/DispatchWorkspace";
import {TicketOversightWorkspace} from "./TicketOversightWorkspace";
import {hasPermission} from "../../../../../packages/contracts/src/permissions";
import { filterTickets } from "../../../../../packages/contracts/src/ticket-search";
import { ticketCategoryOptions } from "../../projectData";
import { ticketStatusOptions } from "../../projectData";
import { ResponsiveTable } from "../../ResponsiveTable";
import {
  formatDate,
  getSlaState,
  getTicketStatusLabel,
} from "../../shared/format";
import { type TicketFilter } from "../../shared/types";
import { Button, IconButton, Checkbox, Select, Input, PageAction } from "../../ui";
import { ActionIcon } from "../business/ActionIcon";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { useWorkspaceViewState } from "../../ui/useWorkspaceViewState";
import { SidePanel } from "../../ui/SidePanel";
import { WorkspaceHeaderActions } from "../../ui/WorkspaceHeaderActions";
import { ActiveFilters, FilterBar, FilterSearch } from "../business/FilterBar";
import "./workspace.css";
import {useIndexedSearch,IndexedSearchNotice} from '../../shared/useIndexedSearch';
import {ticketSourceLabels,ticketSources} from '../../../../../packages/contracts/src/ticket-sources';
export function ManagerTickets() {
  const { session } = useWorkspace();
  return <ManagerTicketList key={session.user.id} userId={session.user.id} />;
}
function ManagerTicketList({ userId }: { userId: string }) {
  const { filters, setField, reset } = useTicketFilters(userId);
  const { query, from, to, category, unitId, applicant, propertyId, tenantId, serviceId, priority, assignedTo, sourceChannel, overdue, archive } = filters;
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Board: the status picker opens per card on request, closed column starts folded.
  const [statusEditing, setStatusEditing] = useState<string | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const {
    managerUi,
    setTicketView,
    ticketView,
    setTicketFilter,
    ticketFilter,
    locale,
    t,
    setManagerScreen,
    moveBoardTicket,
    filteredTickets: availableTickets,
    openTicketCount,
    openTicketDetail,
    busyAction,
    session,
    operations,
  } = useWorkspace();
  const [workspaceMode, setWorkspaceMode] = useWorkspaceViewState(
    `wirehouse.ticket-list.view:${session.user.id}`,
    "tickets",
    ["tickets", "dispatch", "control"] as const,
  );
  const canConfigure=hasPermission(session.user,"services.write");
  const indexedSearch=useIndexedSearch(session.token,'tickets',query);
  const currentMode=workspaceMode==="dispatch"&&!canConfigure?"tickets":workspaceMode;
  const filteredTickets = filterTickets(
    availableTickets.filter((ticket)=>indexedSearch.matches(ticket.id,[ticket.number,ticket.title,ticket.description,ticket.category,ticket.unitNumber,ticket.propertyName,ticket.createdByName,ticket.assignedToName,ticket.tenantName].join(' '))),
    new URLSearchParams({
      q: '',
      from,
      to,
      category,
      unitId,
      createdBy: applicant,
      archive: String(archive),
      propertyId,tenantId,serviceId,priority,assignedTo,sourceChannel,overdue:String(overdue),
    }),
  );
  const schedule = ticketView === "schedule" ? scheduleEvents(filteredTickets, filters.scheduleDate) : [];
  const resultCount = ticketView === "schedule" ? new Set(schedule.map(event => event.ticket.id)).size : filteredTickets.length;
  const activeFilters = [
    ...[
      {key:'property',value:propertyId,label:availableTickets.find(t=>t.propertyId===propertyId)?.propertyName??'Объект',clear:()=>setField("propertyId", '')},
      {key:'tenant',value:tenantId,label:availableTickets.find(t=>t.tenantId===tenantId)?.tenantName??'Контрагент',clear:()=>setField("tenantId", '')},
      {key:'service',value:serviceId,label:operations?.services.find(s=>s.id===serviceId)?.name??'Услуга',clear:()=>setField("serviceId", '')},
      {key:'priority',value:priority,label:t.ticketPriorities[priority as keyof typeof t.ticketPriorities]??'Приоритет',clear:()=>setField("priority", '')},
      {key:'assignee',value:assignedTo,label:assignedTo==='unassigned'?'Не назначен':availableTickets.find(t=>t.assignedTo===assignedTo)?.assignedToName??'Исполнитель',clear:()=>setField("assignedTo", '')},
      {key:'source',value:sourceChannel,label:ticketSourceLabels[sourceChannel]??'Источник',clear:()=>setField("sourceChannel", '')},
    ].filter(f=>f.value).map(f=>({key:f.key,label:f.label,onClear:f.clear})),
    ...(overdue?[{key:'overdue',label:'Просроченные',onClear:()=>setField("overdue", false)}]:[]),
    ...(from
      ? [
          {
            key: "from",
            label: `Создана с ${formatDate(from, locale)}`,
            onClear: () => setField("from", ""),
          },
        ]
      : []),
    ...(to
      ? [
          {
            key: "to",
            label: `Создана по ${formatDate(to, locale)}`,
            onClear: () => setField("to", ""),
          },
        ]
      : []),
    ...(category
      ? [
          {
            key: "category",
            label:
              t.ticketCategories[category as keyof typeof t.ticketCategories],
            onClear: () => setField("category", ""),
          },
        ]
      : []),
    ...(unitId
      ? [
          {
            key: "unit",
            label: `Помещение ${availableTickets.find((ticket) => ticket.unitId === unitId)?.unitNumber ?? "—"}`,
            onClear: () => setField("unitId", ""),
          },
        ]
      : []),
    ...(applicant
      ? [
          {
            key: "applicant",
            label:
              availableTickets.find((ticket) => ticket.createdBy === applicant)
                ?.createdByName ?? "Заявитель",
            onClear: () => setField("applicant", ""),
          },
        ]
      : []),
    ...(archive
      ? [
          {
            key: "archive",
            label: "Выполненные и архив",
            onClear: () => setField("archive", false),
          },
        ]
      : []),
  ];
  const resetFilters = () => {
    reset();
    setTicketFilter("all");
  };
  return (
    <section className="mvp-page ticket-list-page">
      <div className="mvp-page-header">
        <div>
          <h2>{managerUi.titles.tickets}</h2>
        </div>
        <WorkspaceHeaderActions>
          <PageAction
            label="Создать заявку"
            variant="primary"
            onClick={() => setManagerScreen("ticket-create")}
            type="button"
            icon={<ActionIcon name="plus" />}
          />
        </WorkspaceHeaderActions>
      </div>

      <WorkspaceTabs
        label="Работа с заявками"
        idPrefix="ticket-list"
        value={currentMode}
        onChange={(value) =>
          setWorkspaceMode(value === "dispatch" ? "dispatch" : value === "control" ? "control" : "tickets")
        }
        items={[
          { id: "tickets", label: "Заявки", count: openTicketCount },
          ...(canConfigure ? [{ id: "dispatch", label: "Типы и службы" }] : []),
          { id: "control", label: "Контроль" },
        ]}
      />
      <div
        hidden={currentMode !== "tickets"}
        role="tabpanel"
        id="ticket-list-panel-tickets"
        aria-labelledby="ticket-list-tab-tickets"
        className="workspace-pane"
        aria-busy={indexedSearch.loading}
      >
        <FilterBar
          className="ticket-filter-bar"
          actions={
            <>
              <span
                className="ticket-filter-action"
                data-filter-count={activeFilters.length || undefined}
              >
                <IconButton
                  label="Фильтры заявок"
                  title={
                    activeFilters.length
                      ? `Фильтры заявок · Применено: ${activeFilters.length}`
                      : "Фильтры заявок"
                  }
                  aria-pressed={activeFilters.length > 0}
                  aria-haspopup="dialog"
                  onClick={() => setFiltersOpen(true)}
                >
                  <ActionIcon name="filter" />
                </IconButton>
              </span>
              <div className="view-switch" role="group" aria-label="Вид заявок">
                <IconButton
                  label="Список"
                  aria-pressed={ticketView === "table"}
                  onClick={() => setTicketView("table")}
                >
                  <ActionIcon name="list" />
                </IconButton>
                <IconButton
                  label="Канбан"
                  aria-pressed={ticketView === "board"}
                  onClick={() => setTicketView("board")}
                >
                  <ActionIcon name="board" />
                </IconButton>
                <IconButton
                  label="Расписание"
                  aria-pressed={ticketView === "schedule"}
                  onClick={() => setTicketView("schedule")}
                >
                  <ActionIcon name="calendar" />
                </IconButton>
              </div>
            </>
          }
          summary={
            <>
              <span
                className="ticket-filter-result"
                role="status"
                aria-live="polite"
              >
                Найдено: <strong>{resultCount}</strong>
              </span>
              <ActiveFilters
                items={activeFilters}
                onReset={
                  activeFilters.length || query || ticketFilter !== "all"
                    ? resetFilters
                    : undefined
                }
              />
            </>
          }
        >
          <FilterSearch
            label="Поиск"
            ariaLabel="Поиск по номеру, тексту, помещению, заявителю"
            placeholder="Номер, текст, помещение, заявитель"
            value={query}
            onChange={(value) => setField("query", value)}
            maxLength={300}
          />
          <label className="ticket-status-filter">
            <span>Статус</span>
            <Select
              aria-label="Статус заявки"
              onChange={(event) =>
                setTicketFilter(event.target.value as TicketFilter)
              }
              value={ticketFilter}
            >
              <option value="open">{locale === "ru" ? "Открытые" : "Open"}</option>
              <option value="all">
                {/* The menu and dashboard count open tickets; this one does not. */}
                {locale === "ru" ? "Все, включая закрытые" : "All, closed included"}
              </option>
              {ticketStatusOptions.map((status) => (
                <option key={status} value={status}>
                  {t.ticketStatuses[status]}
                </option>
              ))}
            </Select>
          </label>
        </FilterBar>
        <IndexedSearchNotice search={indexedSearch}/>
        <SidePanel
          title="Фильтры заявок"
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          footer={
            <Button variant="primary" onClick={() => setFiltersOpen(false)}>
              Готово
            </Button>
          }
        >
          <div className="form-grid ticket-advanced-filters">
            <label>Объект<Select aria-label='Объект' value={propertyId} onChange={e=>setField("propertyId", e.target.value)}><option value=''>Все объекты</option>{[...new Map(availableTickets.map(t=>[t.propertyId,{id:t.propertyId,name:t.propertyName}])).values()].map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</Select></label>
            <label>Контрагент<Select aria-label='Контрагент' value={tenantId} onChange={e=>setField("tenantId", e.target.value)}><option value=''>Все контрагенты</option>{[...new Map(availableTickets.filter(t=>t.tenantId).map(t=>[t.tenantId,{id:t.tenantId!,name:t.tenantName}])).values()].map(p=><option key={p.id} value={p.id}>{p.name??'Контрагент'}</option>)}</Select></label>
            <label>Услуга<Select aria-label='Услуга' value={serviceId} onChange={e=>setField("serviceId", e.target.value)}><option value=''>Все услуги</option>{(operations?.services??[]).filter(s=>availableTickets.some(t=>t.serviceId===s.id)).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</Select></label>
            <label>Приоритет<Select aria-label='Приоритет' value={priority} onChange={e=>setField("priority", e.target.value)}><option value=''>Все приоритеты</option>{Object.entries(t.ticketPriorities).map(([id,title])=><option key={id} value={id}>{title}</option>)}</Select></label>
            <label>Исполнитель<Select aria-label='Исполнитель' value={assignedTo} onChange={e=>setField("assignedTo", e.target.value)}><option value=''>Все исполнители</option><option value='unassigned'>Не назначен</option>{[...new Map(availableTickets.filter(t=>t.assignedTo).map(t=>[t.assignedTo,{id:t.assignedTo!,name:t.assignedToName}])).values()].map(u=><option key={u.id} value={u.id}>{u.name??'Исполнитель'}</option>)}</Select></label>
            <label>Источник<Select aria-label='Источник' value={sourceChannel} onChange={e=>setField("sourceChannel", e.target.value)}><option value=''>Все источники</option>{ticketSources.map(source=><option key={source} value={source}>{ticketSourceLabels[source]}</option>)}</Select></label>
            <label>
              Создана с
              <Input
                type="date"
                value={from}
                max={to || undefined}
                onChange={(e) => setField("from", e.target.value)}
              />
            </label>
            <label>
              Создана по
              <Input
                type="date"
                value={to}
                min={from || undefined}
                onChange={(e) => setField("to", e.target.value)}
              />
            </label>
            <label>
              Категория
              <Select
                aria-label="Категория"
                value={category}
                onChange={(e) => setField("category", e.target.value)}
              >
                <option value="">Все категории</option>
                {ticketCategoryOptions.map((c) => (
                  <option key={c} value={c}>
                    {t.ticketCategories[c as keyof typeof t.ticketCategories]}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Помещение
              <Select
                aria-label="Помещение"
                value={unitId}
                onChange={(e) => setField("unitId", e.target.value)}
              >
                <option value="">Все помещения</option>
                {[
                  ...new Map(
                    availableTickets.map((t) => [
                      t.unitId,
                      {
                        id: t.unitId,
                        label: `${t.propertyName ?? ""} · ${t.unitNumber ?? ""}`,
                      },
                    ]),
                  ).values(),
                ].map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Заявитель
              <Select
                aria-label="Заявитель"
                value={applicant}
                onChange={(e) => setField("applicant", e.target.value)}
              >
                <option value="">Все заявители</option>
                {[
                  ...new Map(
                    availableTickets.map((t) => [
                      t.createdBy,
                      { id: t.createdBy, name: t.createdByName ?? t.createdBy },
                    ]),
                  ).values(),
                ].map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </label>
            <Checkbox
              checked={overdue}
              onChange={e=>setField("overdue", e.target.checked)}
            >Только просроченные</Checkbox>
            <Checkbox
              checked={archive}
              onChange={(e) => setField("archive", e.target.checked)}
            >
              Только выполненные и архив
            </Checkbox>
          </div>
        </SidePanel>
        {ticketView === "schedule" ? (
          <TicketSchedule events={schedule} day={filters.scheduleDate} setDay={day => setField("scheduleDate", day)} onOpen={openTicketDetail} />
        ) : ticketView === "board" ? (
          <div className="kanban-board">
            {[
              { id: "new", label: "Новые", statuses: ["new"] },
              { id: "accepted", label: "Принятые", statuses: ["accepted"] },
              {
                id: "in_progress",
                label: "В работе",
                statuses: ["in_progress"],
              },
              {
                id: "waiting_tenant",
                label: "Ожидание",
                statuses: ["waiting_tenant"],
              },
              { id: "deferred", label: "Отложены", statuses: ["deferred"] },
              {
                id: "completed",
                label: "Выполнены",
                statuses: ["completed", "resolved"],
              },
              {
                id: "closed",
                label: "Закрыты",
                statuses: ["closed", "rejected"],
              },
            ].map((column) => {
              const columnTickets = filteredTickets.filter((t) => column.statuses.includes(t.status));
              const folded = column.id === "closed" && !closedOpen;
              return (
              <section
                className="kanban-column"
                data-status={column.id}
                data-folded={folded || undefined}
                key={column.id}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  void moveBoardTicket(
                    event.dataTransfer.getData("text/plain"),
                    column.id,
                  );
                }}
              >
                <h3>
                  {column.label} <small>{columnTickets.length}</small>
                </h3>
                {column.id === "closed" && (columnTickets.length > 0 || closedOpen) && (
                  <Button
                    variant="text"
                    className="kanban-fold"
                    aria-expanded={closedOpen}
                    onClick={() => setClosedOpen((value) => !value)}
                  >
                    {closedOpen ? "Свернуть" : "Показать"}
                  </Button>
                )}
                {!folded && !columnTickets.length && <p className="kanban-empty">Заявок нет</p>}
                {!folded && columnTickets.map((ticket) => (
                    <article
                      className="kanban-ticket"
                      draggable
                      key={ticket.id}
                      onDragStart={(event) =>
                        event.dataTransfer.setData("text/plain", ticket.id)
                      }
                    >
                      <Button
                        variant="plain"
                        type="button"
                        className="kanban-ticket-open"
                        onClick={() => openTicketDetail(ticket.id)}
                      >
                        <span className="record-number">{ticket.number}</span>
                        <strong>{ticket.title}</strong>
                      </Button>
                      <p className="kanban-ticket-location">
                        {ticket.propertyName} · {ticket.unitNumber}
                      </p>
                      <small className="kanban-ticket-assignee">
                        {ticket.assignedToName || "Исполнитель не назначен"}
                      </small>
                      {!getSlaState(ticket, locale).finished && (
                        <span
                          className={`status-pill status-pill--${getSlaState(ticket, locale).tone}`}
                        >
                          {getSlaState(ticket, locale).label}
                        </span>
                      )}
                      {/* No live select on every card: scrolling over it changed statuses. */}
                      {statusEditing === ticket.id ? (
                        <Select
                          aria-label={`Статус ${ticket.number}`}
                          value={ticket.status}
                          autoFocus
                          disabled={Boolean(busyAction)}
                          onBlur={() => setStatusEditing(null)}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") setStatusEditing(null);
                          }}
                          onChange={(event) => {
                            setStatusEditing(null);
                            void moveBoardTicket(ticket.id, event.target.value);
                          }}
                        >
                          {ticketStatusOptions.map((status) => (
                            <option key={status} value={status}>
                              {getTicketStatusLabel(status, locale)}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <Button
                          variant="text"
                          className="kanban-status-change"
                          aria-label={`Сменить статус ${ticket.number}`}
                          disabled={Boolean(busyAction)}
                          onClick={() => setStatusEditing(ticket.id)}
                        >
                          Сменить статус
                        </Button>
                      )}
                    </article>
                  ))}
              </section>
              );
            })}
          </div>
        ) : (
          <article className="ticket-table data-register data-register--comfortable">
            <div className="mvp-table-wrap">
              <ResponsiveTable className="mvp-table register-table ticket-register-table">
                <thead>
                  <tr>
                    <th>№</th>
                    <th>{t.fields.title}</th>
                    <th>{t.fields.tenant}</th>
                    <th>{t.fields.priority}</th>
                    <th>{t.fields.status}</th>
                    <th>Срок</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTickets.map((ticket) => (
                    <tr
                      key={ticket.id}
                      onClick={() => openTicketDetail(ticket.id)}
                    >
                      <td className="ticket-cell-number">{ticket.number}</td>
                      <td className="register-cell--primary">
                        <strong>{ticket.title}</strong>
                        <small>
                          {ticket.propertyName ?? "—"} ·{" "}
                          {ticket.unitNumber ?? "—"}
                        </small>
                      </td>
                      <td>{ticket.tenantName ?? "—"}</td>
                      <td>
                        {
                          t.ticketPriorities[
                            ticket.priority as keyof typeof t.ticketPriorities
                          ]
                        }
                      </td>
                      <td>
                        <TicketStatus ticket={ticket} locale={locale} />
                      </td>
                      <td>
                        <span
                          className={`status-pill status-pill--${getSlaState(ticket, locale).tone}`}
                        >
                          {getSlaState(ticket, locale).label}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </ResponsiveTable>
            </div>
            {filteredTickets.length === 0 ? (
              <div className="empty-state">{t.hints.ticketEmpty}</div>
            ) : null}
          </article>
        )}
      </div>
      <div
        hidden={currentMode !== "dispatch"}
        role="tabpanel"
        id="ticket-list-panel-dispatch"
        aria-labelledby="ticket-list-tab-dispatch"
      >
        {canConfigure&&<DispatchWorkspace />}
      </div>
      <div hidden={workspaceMode!=="control"} role="tabpanel" id="ticket-list-panel-control" aria-labelledby="ticket-list-tab-control">{workspaceMode==="control"&&<TicketOversightWorkspace/>}</div>
    </section>
  );
}
