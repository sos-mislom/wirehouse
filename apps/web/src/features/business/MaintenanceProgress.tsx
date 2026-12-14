import { useState } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { apiRequest, authenticatedFetch } from "../../api/client";
import { deliverFile } from "../../platform/native";
import { Button, IconButton, Input, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { getTicketStatusLabel } from "../../shared/format";
import { Disclosure, Feedback, Register, date, useResource } from "./shared";
import { ActionIcon } from "./ActionIcon";
import { MaintenanceTaskChange } from "./MaintenanceTaskChange";
import type {
  MaintenanceReport,
  MaintenanceReportFilter,
} from "../../../../../packages/contracts/src/maintenance-progress";
import "./maintenance-progress.css";

const empty: MaintenanceReport = {
  items: [],
  byProperty: [],
  byTeam: [],
  filters: {},
  options: { properties: [], teams: [] },
  summary: {
    planned: 0,
    completed: 0,
    overdue: 0,
    rescheduled: 0,
    completionPercent: 0,
    actualHours: 0,
  },
};
const number = (value: number) =>
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 }).format(value);
export function MaintenanceProgress() {
  const { session, openTicketDetail, refreshWorkspace, locale } =
    useWorkspace();
  const [filters, setFilters] = useState<MaintenanceReportFilter>({});
  const [applied, setApplied] = useState<MaintenanceReportFilter>({});
  const [view, setView] = useState("tasks");
  const query = new URLSearchParams(
    Object.entries(applied).filter(([, value]) => Boolean(value)),
  );
  const endpoint =
    "/api/maintenance/progress" + (query.size ? "?" + query : "");
  const resource = useResource<MaintenanceReport>(
    session.token,
    endpoint,
    empty,
  );
  const [selected, setSelected] = useState("");
  const [formRevision, setFormRevision] = useState(0);
  const [changeDirty, setChangeDirty] = useState(false);
  const item = resource.data.items.find((i) => i.ticketId === selected);
  const invalidPeriod = Boolean(
    filters.from && filters.to && filters.from > filters.to,
  );
  const groupRows =
    view === "properties" ? resource.data.byProperty : resource.data.byTeam;
  const exportFile = () =>
    resource.run(async () => {
      const response = await authenticatedFetch(
        `/api/maintenance/progress.xlsx${query.size ? "?" + query : ""}`,
        session.token,
        {
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!response.ok)
        throw new Error(
          "Не удалось выгрузить отчет. Обновите данные и повторите.",
        );
      await deliverFile(await response.blob(), "maintenance-progress.xlsx");
    }, "Отчет выгружен");
  return (
    <Disclosure title="Исполнение ППР">
      <form
        className="maintenance-report-filters"
        onSubmit={(event) => {
          event.preventDefault();
          if (!invalidPeriod) setApplied({ ...filters });
        }}
      >
        <label>
          Объект
          <Select
            aria-label="Объект"
            value={filters.propertyId || ""}
            onChange={(e) =>
              setFilters({
                ...filters,
                propertyId: e.target.value || undefined,
                teamId: undefined,
              })
            }
          >
            <option value="">Все объекты</option>
            {resource.data.options.properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Ответственная служба
          <Select
            aria-label="Ответственная служба"
            value={filters.teamId || ""}
            onChange={(e) =>
              setFilters({ ...filters, teamId: e.target.value || undefined })
            }
          >
            <option value="">Все службы</option>
            <option value="unassigned">Без службы</option>
            {resource.data.options.teams
              .filter(
                (t) =>
                  !filters.propertyId || t.propertyId === filters.propertyId,
              )
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.active ? "" : " · отключена"}
                </option>
              ))}
          </Select>
        </label>
        <label>
          Плановая дата с
          <Input
            aria-label="Плановая дата с"
            type="date"
            value={filters.from || ""}
            max={filters.to || undefined}
            onChange={(e) =>
              setFilters({ ...filters, from: e.target.value || undefined })
            }
          />
        </label>
        <label>
          По
          <Input
            aria-label="По"
            type="date"
            value={filters.to || ""}
            min={filters.from || undefined}
            onChange={(e) =>
              setFilters({ ...filters, to: e.target.value || undefined })
            }
          />
        </label>
        <div className="mvp-actions">
          <Button type="submit" disabled={invalidPeriod || resource.busy}>
            Применить
          </Button>
          <IconButton
            type="button"
            label="Экспорт отчета ППР в XLSX"
            disabled={resource.loading || resource.busy}
            onClick={exportFile}
          >
            <ActionIcon name="download" />
          </IconButton>
        </div>
      </form>
      {invalidPeriod && (
        <p className="notice notice--error" role="alert">
          Конец периода раньше начала.
        </p>
      )}
      {!item && <Feedback {...resource} />}
      <dl className="business-stats maintenance-report-summary">
        {Object.entries({
          planned: "План",
          completed: "Выполнено",
          overdue: "Просрочено",
          rescheduled: "Перенесено",
          completionPercent: "Выполнение",
          actualHours: "Факт, ч",
        }).map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>
              {number(
                resource.data.summary[
                  key as keyof MaintenanceReport["summary"]
                ],
              )}
              {key === "completionPercent" ? " %" : ""}
            </dd>
          </div>
        ))}
      </dl>
      <WorkspaceTabs
        label="Отчет ППР"
        items={[
          { id: "tasks", label: "Задания" },
          { id: "properties", label: "По объектам" },
          { id: "teams", label: "По службам" },
        ]}
        value={view}
        onChange={setView}
      />
      {view === "tasks" ? (
        <Register
          title="Задания ППР"
          empty="За выбранный период заданий ППР нет. Задания появляются по графикам на вкладке «Графики»; проверьте даты и объект в фильтре."
          rows={resource.data.items.map((i) => ({ ...i, id: i.ticketId }))}
          selectedId={selected}
          onSelect={(i) => {
            setSelected(i.ticketId);
            setChangeDirty(false);
          }}
          searchText={(i) =>
            `${i.number} ${i.title} ${i.propertyName} ${i.teamName || ""}`
          }
          columns={[
            {
              key: "task",
              label: "Задание",
              render: (i) => (
                <>
                  {i.number}
                  <small>{i.title}</small>
                </>
              ),
            },
            {
              key: "property",
              label: "Объект / служба",
              render: (i) => (
                <>
                  {i.propertyName}
                  <small>{i.teamName || "Без службы"}</small>
                </>
              ),
            },
            {
              key: "status",
              label: "Статус",
              render: (i) => <span className={`status-pill status-pill--${i.status}`}>{getTicketStatusLabel(i.status, locale)}</span>,
            },
            {
              key: "plan",
              label: "Плановая дата",
              render: (i) => (
                <span className="maintenance-report-date">
                  {date(i.plannedOn)}
                </span>
              ),
            },
            {
              key: "due",
              label: "Текущий срок",
              render: (i) => (
                <>
                  <span className="maintenance-report-date">
                    {date(i.dueAt)}
                  </span>
                  {i.overdue && <small>Просрочено</small>}
                </>
              ),
            },
            {
              key: "fact",
              label: "Факт",
              render: (i) => (
                <span className="maintenance-report-date">
                  {date(i.completedAt)}
                </span>
              ),
            },
            {
              key: "hours",
              label: "Факт, ч",
              align: "end",
              render: (i) => number(i.actualHours),
              optional: true,
            },
          ]}
        />
      ) : (
        <Register
          key={view}
          title={view === "properties" ? "По объектам" : "По службам"}
          rows={groupRows.map((g) => ({ ...g, id: g.id || "unassigned" }))}
          searchText={(g) => g.name}
          columns={[
            {
              key: "name",
              label: view === "properties" ? "Объект" : "Служба",
              render: (g) => g.name,
            },
            {
              key: "planned",
              label: "План",
              render: (g) => g.planned,
              align: "end",
            },
            {
              key: "completed",
              label: "Выполнено",
              render: (g) => g.completed,
              align: "end",
            },
            {
              key: "overdue",
              label: "Просрочено",
              render: (g) => g.overdue,
              align: "end",
            },
            {
              key: "rescheduled",
              label: "Перенесено",
              render: (g) => g.rescheduled,
              align: "end",
            },
            {
              key: "percent",
              label: "Выполнение",
              render: (g) => `${number(g.completionPercent)} %`,
              align: "end",
            },
          ]}
        />
      )}
      {item && (
        <SidePanel
          title={item.number}
          onClose={() => setSelected("")}
          dirty={changeDirty}
          busy={resource.busy}
        >
          <Feedback {...resource} />
          <h3>{item.title}</h3>
          <p>
            {item.propertyName} · {item.teamName || "Без службы"}
          </p>
          <Button onClick={() => openTicketDetail(item.ticketId)}>
            Открыть заявку
          </Button>
          {(item.capabilities.reschedule || item.capabilities.remark) && (
            <MaintenanceTaskChange
              key={`${item.ticketId}:${formRevision}`}
              item={item}
              busy={resource.busy}
              loading={resource.loading}
              onDirty={() => setChangeDirty(true)}
              onSave={async (body) => {
                const saved = await resource.run(async () => {
                  await apiRequest(
                    `/api/maintenance/tickets/${item.ticketId}/change`,
                    { token: session.token, method: "POST", body },
                  );
                  await refreshWorkspace();
                }, "Изменение задания сохранено");
                if (saved) {
                  setFormRevision((v) => v + 1);
                  setChangeDirty(false);
                }
              }}
            />
          )}
          <ol className="record-timeline">
            {item.changes.map((c) => (
              <li key={c.id}>
                {c.toDate ? `${date(c.fromDate)} → ${date(c.toDate)} · ` : ""}
                {c.reason}
                {c.remark && <p>{c.remark}</p>}
                <small>{date(c.createdAt)}</small>
              </li>
            ))}
          </ol>
        </SidePanel>
      )}
    </Disclosure>
  );
}
