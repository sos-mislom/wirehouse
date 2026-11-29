import { useState } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { authenticatedFetch } from "../../api/client";
import {
  ApiError,
  isRequestCancelled,
  normalizeRequestError,
} from "../../api/read-errors";
import { errorCorrelation } from "../../api/request-trace";
import { deliverFile } from "../../platform/native";
import { Button, Checkbox, IconButton, Input, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import {
  ActionIcon,
  Feedback,
  Register,
  useResource,
} from "../business/shared";
import { CustomTicketFields } from "./CustomTicketFields";
import type {
  TicketOversightReport,
  TicketOversightRow,
} from "../../../../../packages/contracts/src/ticket-oversight";
import type { TicketType } from "../../../../../packages/contracts/src/ticket-catalog";
import type { ServiceTeam } from "../../../../../packages/contracts/src/business-workflows";
import "./ticket-oversight.css";
import {ticketSources,ticketSourceLabels} from '../../../../../packages/contracts/src/ticket-sources';
import {ticketStatusOptions} from '../../projectData';
import {FilterBar,ActiveFilters} from '../business/FilterBar';
const date = (value: string | null | undefined) =>
  value
    ? new Date(value).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const overdue = (minutes: number) =>
  minutes >= 1440
    ? `${Math.round(minutes / 144) / 10} дн.`
    : `${Math.ceil(minutes / 60)} ч`;
export function TicketOversightWorkspace() {
  const { session, overview, openTicketDetail, t, locale } = useWorkspace();
  const [tab, setTab] = useState("deadlines"),
    [property, setProperty] = useState(""),
    [team, setTeam] = useState(""),
    [assignee, setAssignee] = useState(""),
    [type, setType] = useState(""),
    [status,setStatus]=useState(''),[sourceChannel,setSourceChannel]=useState(''),
    [groupBy,setGroupBy]=useState<'property'|'type'|'status'|'source'|'team'|'assignee'>('team'),
    [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [clock, setClock] = useState("all"),
    [repeatBy, setRepeatBy] = useState("unit"),
    [maintenance, setMaintenance] = useState(false),
    [selected, setSelected] = useState<TicketOversightRow | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [filtersOpen,setFiltersOpen]=useState(false);
  const query = new URLSearchParams({
    propertyId: property,
    teamId: team,
    assignedTo: assignee,
    ticketTypeId: type,
    status,sourceChannel,
    from,
    to,
    clock,
    repeatBy,
    includeMaintenance: String(maintenance),
  }).toString();
  const resource = useResource<TicketOversightReport>(
    session.token,
    "/api/tickets/oversight?" + query,
    {
      items: [],
      summary: {
        total: 0,
        reactionOverdue: 0,
        completionOverdue: 0,
        paused: 0,
      },
      repeats: [],
    },
  );
  const catalog = useResource<{ items: TicketType[] }>(
      session.token,
      "/api/ticket-types?all=true",
      { items: [] },
    ),
    dispatch = useResource<{ teams: ServiceTeam[] }>(
      session.token,
      "/api/dispatch",
      { teams: [] },
    );
  const download = async () => {
    if (downloadBusy) return;
    setDownloadBusy(true);
    resource.setError("");
    try {
      const response = await authenticatedFetch(
        "/api/tickets/oversight.xlsx?" + query,
        session.token,
        { signal: AbortSignal.timeout(30000) },
      );
      if (!response.ok)
        throw new ApiError(
          "Не удалось скачать отчёт. Повторите попытку.",
          response.status,
          "REPORT_DOWNLOAD_FAILED",
          [],
          undefined,
          errorCorrelation(response),
        );
      await deliverFile(await response.blob(), "Контроль заявок.xlsx");
    } catch (error) {
      if (!isRequestCancelled(error)) {
        const failure = normalizeRequestError(error);
        resource.setError(
          failure instanceof ApiError
            ? failure.message
            : "Не удалось скачать отчёт. Повторите попытку.",
        );
      }
    } finally {
      setDownloadBusy(false);
    }
  };
  const filters = (
    <div className="ticket-oversight-filters">
      <label>
        <span>Объект</span>
        <Select
          value={property}
          onChange={(event) => {
            setProperty(event.target.value);
            setType("");
            setTeam("");
          }}
        >
          <option value="">Все объекты</option>
          {overview.properties.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </Select>
      </label>
      <label>
        <span>Тип обращения</span>
        <Select value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">Все типы</option>
          {catalog.data.items
            .filter((row) => !property || row.propertyId === property)
            .map((row) => (
              <option key={row.id} value={row.id}>
                {row.title}
              </option>
            ))}
        </Select>
      </label>
      <label>
        <span>Служба</span>
        <Select value={team} onChange={(event) => setTeam(event.target.value)}>
          <option value="">Все службы</option>
          {dispatch.data.teams
            .filter((row) => !property || row.propertyId === property)
            .map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
        </Select>
      </label>
      <label><span>Статус</span><Select aria-label='Статус' value={status} onChange={e=>setStatus(e.target.value)}><option value=''>Все статусы</option>{ticketStatusOptions.map(status=><option key={status} value={status}>{t.ticketStatuses[status]}</option>)}</Select></label>
      <label><span>Источник</span><Select aria-label='Источник' value={sourceChannel} onChange={e=>setSourceChannel(e.target.value)}><option value=''>Все источники</option>{ticketSources.map(source=><option key={source} value={source}>{ticketSourceLabels[source]}</option>)}</Select></label>
      <label>
        <span>Исполнитель</span>
        <Select
          value={assignee}
          onChange={(event) => setAssignee(event.target.value)}
        >
          <option value="">Все исполнители</option>
          {overview.team
            .filter(
              (row) =>
                row.role !== "tenant" &&
                (!property || !row.propertyId || row.propertyId === property),
            )
            .map((row) => (
              <option key={row.id} value={row.id}>
                {row.fullName}
              </option>
            ))}
        </Select>
      </label>
      <label>
        <span>Созданы с</span>
        <Input
          type="date"
          value={from}
          onChange={(event) => setFrom(event.target.value)}
        />
      </label>
      <label>
        <span>По</span>
        <Input
          type="date"
          min={from}
          value={to}
          onChange={(event) => setTo(event.target.value)}
        />
      </label>
      <Checkbox
        checked={maintenance}
        onChange={(event) => setMaintenance(event.target.checked)}
      >
        Включить задания ППР
      </Checkbox>
    </div>
  );
  const activeFilters=[
    {key:'property',value:property,label:overview.properties.find(p=>p.id===property)?.name??'Объект',clear:()=>setProperty('')},
    {key:'type',value:type,label:catalog.data.items.find(t=>t.id===type)?.title??'Тип обращения',clear:()=>setType('')},
    {key:'team',value:team,label:dispatch.data.teams.find(t=>t.id===team)?.name??'Служба',clear:()=>setTeam('')},
    {key:'assignee',value:assignee,label:overview.team.find(u=>u.id===assignee)?.fullName??'Исполнитель',clear:()=>setAssignee('')},
    {key:'status',value:status,label:t.ticketStatuses[status as keyof typeof t.ticketStatuses]??'Статус',clear:()=>setStatus('')},
    {key:'source',value:sourceChannel,label:ticketSourceLabels[sourceChannel]??'Источник',clear:()=>setSourceChannel('')},
    {key:'from',value:from,label:'С '+from,clear:()=>setFrom('')},{key:'to',value:to,label:'По '+to,clear:()=>setTo('')},
    {key:'maintenance',value:maintenance?'yes':'',label:'С заданиями ППР',clear:()=>setMaintenance(false)},
  ].filter(f=>f.value).map(f=>({key:f.key,label:f.label,onClear:f.clear}));
  const resetFilters=()=>{setProperty('');setType('');setTeam('');setAssignee('');setStatus('');setSourceChannel('');setFrom('');setTo('');setMaintenance(false);setClock('all');};
  return (
    <section className="ticket-oversight">
      <WorkspaceTabs
        label="Контроль заявок"
        value={tab}
        onChange={setTab}
        items={[
          { id: "deadlines", label: "Сроки" },
          {id:'summary',label:'Сводка'},
          { id: "repeats", label: "Повторные обращения" },
        ]}
      />
      <Feedback {...resource} />
      <FilterBar actions={<IconButton label='Фильтры отчёта' aria-pressed={activeFilters.length>0} onClick={()=>setFiltersOpen(true)}><ActionIcon name='filter'/></IconButton>} summary={activeFilters.length?<ActiveFilters items={activeFilters} onReset={resetFilters}/>:undefined}>
        {tab==='summary'?<label><span>Группировать</span><Select aria-label='Группировка сводки' value={groupBy} onChange={e=>setGroupBy(e.target.value as typeof groupBy)}><option value='property'>По объекту</option><option value='type'>По типу обращения</option><option value='status'>По статусу</option><option value='source'>По источнику</option><option value='team'>По службе</option><option value='assignee'>По исполнителю</option></Select></label>:tab==='repeats'?<label><span>Группировать</span><Select aria-label='Группировать повторные обращения' value={repeatBy} onChange={e=>setRepeatBy(e.target.value)}><option value='unit'>По помещению</option><option value='equipment'>По оборудованию</option><option value='category'>По категории</option></Select></label>:<label><span>Нарушение срока</span><Select value={clock} onChange={e=>setClock(e.target.value)}><option value='all'>Все заявки</option><option value='reaction'>Просрочена реакция</option><option value='completion'>Просрочено выполнение</option></Select></label>}
      </FilterBar>
      <SidePanel title='Фильтры отчёта' open={filtersOpen} onClose={()=>setFiltersOpen(false)} footer={<Button variant='primary' onClick={()=>setFiltersOpen(false)}>Готово</Button>}>{filters}</SidePanel>
      <dl className="business-stats">
        <div>
          <dt>Всего</dt>
          <dd>{resource.data.summary.total}</dd>
        </div>
        <div>
          <dt>Просрочена реакция</dt>
          <dd>{resource.data.summary.reactionOverdue}</dd>
        </div>
        <div>
          <dt>Просрочено выполнение</dt>
          <dd>{resource.data.summary.completionOverdue}</dd>
        </div>
        <div>
          <dt>На паузе</dt>
          <dd>{resource.data.summary.paused}</dd>
        </div>
      </dl>
      {tab==='summary'?<Register title='Нагрузка и обращения' rows={resource.data.groups?.[groupBy]??[]} searchText={row=>row.label} action={<IconButton label='Скачать отчёт XLSX' busy={downloadBusy} onClick={()=>void download()}><ActionIcon name='download'/></IconButton>} columns={[{key:'group',label:'Группа',render:row=><strong>{row.label}</strong>},{key:'total',label:'Всего',render:row=>row.total},{key:'new',label:'Новые',render:row=>row.new},{key:'inProgress',label:'В работе',render:row=>row.inProgress},{key:'completed',label:'Выполнено',render:row=>row.completed},{key:'overdue',label:'Просрочено',render:row=>row.overdue}]}/>:tab === "deadlines" ? (
        <Register
          title="Контроль сроков"
          rows={resource.data.items}
          searchText={(row) =>
            [
              row.number,
              row.title,
              row.unitNumber,
              row.ticketTypeTitle,
              ...Object.values(row.customFields).map(String),
            ].join(" ")
          }
          onSelect={setSelected}
          action={
            <IconButton
              label="Скачать отчёт XLSX"
              busy={downloadBusy}
              onClick={() => void download()}
            >
              <ActionIcon name="download" />
            </IconButton>
          }
          columns={[
            {
              key: "number",
              label: "Заявка",
              render: (row) => (
                <strong>
                  {row.number} · {row.title}
                </strong>
              ),
            },
            { key: "type", label: "Тип", render: (row) => row.ticketTypeTitle },
            {
              key: "unit",
              label: "Помещение",
              render: (row) => `${row.propertyName} · ${row.unitNumber}`,
            },
            {
              key: "assignee",
              label: "Исполнитель",
              render: (row) => row.assignedToName ?? "Не назначен",
            },
            {
              key: "reaction",
              label: "Реакция",
              render: (row) =>
                !row.sla.tracking ? (
                  "Не отслеживалась"
                ) : row.sla.reaction?.overdue ? (
                  <span className="ticket-clock-breach">
                    {overdue(row.sla.reaction.overdueMinutes)}
                  </span>
                ) : (
                  date(row.sla.reaction?.finishedAt ?? row.sla.reaction?.dueAt)
                ),
            },
            {
              key: "completion",
              label: "Выполнение",
              render: (row) =>
                row.sla.completion.overdue ? (
                  <span className="ticket-clock-breach">
                    {overdue(row.sla.completion.overdueMinutes)}
                  </span>
                ) : (
                  date(
                    row.sla.completion.finishedAt ?? row.sla.completion.dueAt,
                  )
                ),
            },
          ]}
        />
      ) : (
        <Register
          title="Повторные обращения"
          rows={resource.data.repeats.map((row) => ({ ...row, id: row.key }))}
          searchText={(row) => {
            const sample = resource.data.items.find(
              (item) => item.id === row.ticketIds[0],
            );
            return `${row.label} ${sample?.propertyName} ${sample?.unitNumber} ${sample?.equipmentName} ${row.ticketTypeTitle}`;
          }}
          columns={[
            {
              key: "group",
              label: "Группа",
              render: (row) => row.label,
            },
            { key: "count", label: "Обращений", render: (row) => row.count },
            {
              key: "tickets",
              label: "Заявки",
              render: (row) => (
                <div className="button-row">
                  {row.ticketIds.map((id) => (
                    <Button
                      key={id}
                      variant="text"
                      onClick={() => openTicketDetail(id)}
                    >
                      {resource.data.items.find((item) => item.id === id)
                        ?.number ?? "Открыть"}
                    </Button>
                  ))}
                </div>
              ),
            },
          ]}
        />
      )}
      {selected && (
        <SidePanel
          title={selected.number}
          onClose={() => setSelected(null)}
          footer={
            <Button onClick={() => openTicketDetail(selected.id)}>
              Открыть заявку
            </Button>
          }
        >
          <h3>{selected.title}</h3>
          <dl className="ticket-context-facts">
            <div>
              <dt>Тип</dt>
              <dd>{selected.ticketTypeTitle}</dd>
            </div>
            <div>
              <dt>Статус</dt>
              <dd>
                {t.ticketStatuses[
                  selected.status as keyof typeof t.ticketStatuses
                ] ?? selected.status}
              </dd>
            </div>
            <CustomTicketFields
              readOnly
              definitions={selected.fieldDefinitions}
              values={selected.customFields}
            />
          </dl>
          <h3>Изменения и причины</h3>
          {selected.history.length ? (
            selected.history.map((event) => (
              <article key={event.id}>
                <strong>
                  {date(event.createdAt)} · {event.actorName ?? "Система"}
                </strong>
                <p>{event.reason ?? "—"}</p>
              </article>
            ))
          ) : (
            <p className="field-hint">Изменений пока нет</p>
          )}
        </SidePanel>
      )}
    </section>
  );
}
