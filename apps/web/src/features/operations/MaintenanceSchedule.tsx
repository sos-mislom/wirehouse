import { useMemo, useState } from "react";
import type { MaintenanceReportOptions } from "../../../../../packages/contracts/src/maintenance-progress";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { localDay, remainingDays } from "../../shared/calendar";
import { Button, IconButton, Input, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { ActionIcon, useResource } from "../business/shared";
import { date, statusNames, type Row, type Ticket } from "./shared";
import type { OperationsModel } from "./useOperationsModel";
import { maintenancePresets, draftFromPreset, type MaintenancePreset } from "./maintenance-presets";
import "./maintenance-schedule.css";

const intervalNames: Record<string, string> = {
  days: "Ежедневно", weeks: "Еженедельно", months: "Ежемесячно", years: "Ежегодно",
};
const units: Record<string, string> = { days: "дн.", weeks: "нед.", months: "мес.", years: "г." };

function frequency(recurrence: string, count: number) {
  return count === 1 ? intervalNames[recurrence] : `Раз в ${count} ${units[recurrence]}`;
}

function Presets({ onChoose, onClose }: {
  onChoose: (preset: MaintenancePreset) => void;
  onClose: () => void;
}) {
  return (
    <SidePanel title="Шаблоны ППР" onClose={onClose}>
      <p className="ppr-hint">Сверьте периодичность с паспортом оборудования. Новые графики из шаблонов сохраняются на паузе.</p>
      <ul className="ppr-presets">
        {maintenancePresets.map((preset) => (
          <li key={preset.name}>
            <div className="ppr-preset-head">
              <div><strong>{preset.name}</strong><small>{intervalNames[preset.recurrence]}</small></div>
              <IconButton variant="primary" label={`Создать график · ${preset.name}`} onClick={() => onChoose(preset)}>
                <ActionIcon name="plus" />
              </IconButton>
            </div>
            <ol>{preset.checklist.map((line) => <li key={line}>{line}</li>)}</ol>
          </li>
        ))}
      </ul>
    </SidePanel>
  );
}

export function MaintenanceSchedule({ model, selectedId, onSelect }: {
  model: OperationsModel;
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const { overview, data, tickets, property, setProperty, setDraft, busy, onTicket } = model;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [presets, setPresets] = useState(false);
  const writable = hasPermission(model.user, "maintenance.write");
  const options = useResource<MaintenanceReportOptions>(model.token, "/api/maintenance/options", { properties: [], teams: [] });
  const today = localDay();
  const schedules = useMemo(() => {
    const properties = new Map(overview.properties.map(p => [p.id, p.name]));
    const rooms = new Map(overview.units.map(u => [u.id, u.number]));
    const users = new Map(data.users.map(u => [u.id, u.fullName]));
    const teams = new Map(options.data.teams.map(t => [t.id, t.name]));
    const equipment = new Map(data.equipment.map(e => [e.id, e.name]));
    const tasks = new Map<string, Ticket[]>();
    for (const ticket of tickets) {
      const id = ticket.maintenancePlanId;
      if (!id || ["completed", "closed", "resolved", "rejected"].includes(ticket.status)) continue;
      if (!tasks.has(id)) tasks.set(id, []);
      tasks.get(id)!.push(ticket);
    }
    return data.plans.filter(p => !property || p.propertyId === property).map(plan => {
      const context = [properties.get(plan.propertyId ?? ""), rooms.get(plan.unitId), equipment.get(plan.equipmentId)].filter(Boolean).join(" · ");
      const unassigned = !plan.responsibleId && !plan.responsibleTeamId;
      const owner = [users.get(plan.responsibleId), teams.get(plan.responsibleTeamId)].filter(Boolean).join(" · ")
        || (unassigned ? "Не назначен" : "Ответственный назначен");
      const open = tasks.get(plan.id) ?? [];
      const expired = Boolean(plan.endDate && (plan.nextDate > plan.endDate || (!plan.active && plan.endDate < today)));
      const days = remainingDays(plan.nextDate);
      const search = [plan.name, context, owner, ...open.map(t => t.number)].join(" ").toLowerCase();
      return { plan, context, owner, unassigned, open, expired, days, search };
    }).sort((a,b) => Number(b.plan.active) - Number(a.plan.active) || Number(a.expired) - Number(b.expired)
      || a.days - b.days || String(a.plan.name).localeCompare(String(b.plan.name), "ru"));
  }, [overview, data, tickets, property, options.data.teams, today]);
  const term = query.trim().toLowerCase();
  const shown = schedules.filter(item => {
    if (!item.search.includes(term)) return false;
    switch (filter) {
      case "active": return item.plan.active;
      case "issued": return item.open.length > 0;
      case "soon": return item.plan.active && item.days >= 0 && item.days < 7;
      case "unassigned": return !item.expired && item.unassigned;
      case "paused": return !item.expired && !item.plan.active;
      case "ended": return item.expired;
      default: return true;
    }
  });

  function fromPreset(preset: MaintenancePreset) {
    if (busy || !writable) return;
    setPresets(false);
    setFilter("");
    setQuery("");
    model.create();
    setDraft(current => current && ({ ...current, ...draftFromPreset(preset, localDay()) }));
  }
  function edit(row: Row, toggle = false) {
    model.setError("");
    model.setNotice("");
    setDraft({
      ...row,
      planYear: row.planYear ?? Number(row.nextDate.slice(0,4)),
      quantity: row.quantity ?? 1,
      normHours: row.normHours ?? 0,
      ...(toggle ? { active: !row.active, confirmScheduleChange: true } : {}),
    });
  }

  return (
    <section className="ppr-schedule" aria-label="Графики ППР">
      <div className="ppr-toolbar">
        <Input type="search" aria-label="Поиск по графикам" placeholder="Задача, объект, ответственный" value={query} onChange={e => setQuery(e.target.value)} />
        <Select aria-label="Объект" value={property} onChange={e => setProperty(e.target.value)}>
          <option value="">Все объекты</option>
          {overview.properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Select aria-label="Отбор графиков" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">Все графики</option>
          <option value="active">Действующие</option>
          <option value="issued">Открытые задания</option>
          <option value="soon">Ближайшие 7 дней</option>
          <option value="unassigned">Без ответственного</option>
          <option value="paused">На паузе</option>
          <option value="ended">Завершённые</option>
        </Select>
        {writable && <div className="ppr-create">
          <Button disabled={busy} onClick={() => setPresets(true)}><ActionIcon name="list" /> Из шаблона</Button>
          <IconButton label="Добавить: ППР" variant="primary" disabled={busy} onClick={model.create}><ActionIcon name="plus" /></IconButton>
        </div>}
      </div>
      {presets && writable && <Presets onChoose={fromPreset} onClose={() => setPresets(false)} />}
      <ul className="ppr-list">
        {shown.map(({plan, context, owner, open, expired, days}) => (
          <li key={plan.id} className="ppr-row" data-current={selectedId === plan.id}>
            <button type="button" className="ppr-details" onClick={() => onSelect(plan.id)}>
              <span className="ppr-title"><strong>{plan.name}</strong><small>{context}</small></span>
              <span className="ppr-owner">{owner}</span>
              <span className="ppr-due" data-late={plan.active && days < 0}>
                <strong>{expired ? "График завершён" : !plan.active ? "На паузе" :
                  days === 0 ? "Сегодня" : days === 1 ? "Завтра" : date(plan.nextDate)}</strong>
                <small>{frequency(plan.recurrence, plan.intervalCount)}</small>
              </span>
            </button>
            {writable && <div className="ppr-actions">
              <IconButton disabled={busy} label={`Изменить график · ${plan.name}`} onClick={() => edit(plan)}><ActionIcon name="edit" /></IconButton>
              {!expired && <IconButton disabled={busy} label={`${plan.active ? "Приостановить" : "Включить"} график · ${plan.name}`} onClick={() => edit(plan, true)}>
                <ActionIcon name={plan.active ? "pause" : "power"} />
              </IconButton>}
            </div>}
            {open.length > 0 && <div className="ppr-tasks">
              {open.map(t => <Button key={t.id} variant="text" onClick={() => onTicket(t.id)}>
                {t.number} · {statusNames[t.status] ?? "Открыта"} <ActionIcon name="next" />
              </Button>)}
            </div>}
          </li>
        ))}
      </ul>
      {model.loaded && !shown.length && <p className="ppr-hint" role="status">
        {filter || term ? "Нет графиков по заданным условиям" : "Графиков ППР пока нет"}
        {(filter || term) && <Button variant="text" onClick={() => {setQuery(""); setFilter("");}}>Сбросить фильтры</Button>}
      </p>}
    </section>
  );
}
