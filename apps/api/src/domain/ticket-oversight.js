import { businessError } from "./accounting.js";
import { contextCan } from "./context-access.js";
import { ticketSlaView } from "./ticket-sla.js";
import { ticketRelations } from "./ticket-links.js";
import { ticketTypeTitles } from "./ticket-catalog.js";
import { z } from "zod";
import {ticketSourceLabels} from '../../../../packages/contracts/src/ticket-sources.ts';
const statusTitles={new:'Новая',accepted:'Принята',in_progress:'В работе',completed:'Выполнена',closed:'Закрыта',rejected:'Отменена',waiting_tenant:'Ожидает арендатора',deferred:'Отложена',resolved:'Решена'};
export function ticketStatistics(items){
 const dimensions={property:r=>[r.propertyId,r.propertyName],type:r=>[r.ticketTypeId??r.category,r.ticketTypeTitle],status:r=>[r.status,statusTitles[r.status]??r.status],source:r=>[r.sourceChannel??'web',ticketSourceLabels[r.sourceChannel??'web']??'Другой источник'],team:r=>[r.teamId??'none',r.teamName??'Не назначена'],assignee:r=>[r.assignedTo??'none',r.assignedToName??'Не назначен']},result={};
 for(const [dimension,key]of Object.entries(dimensions)){const groups=new Map();for(const row of items){const[id,label]=key(row);if(!groups.has(id))groups.set(id,{id,label,total:0,new:0,inProgress:0,completed:0,overdue:0});const g=groups.get(id);g.total++;if(row.status==='new')g.new++;if(['accepted','in_progress','waiting_tenant','deferred'].includes(row.status))g.inProgress++;if(['completed','resolved','closed'].includes(row.status))g.completed++;if(!['closed','completed','resolved','rejected'].includes(row.status)&&(row.sla.reaction?.overdue||row.sla.completion.overdue))g.overdue++;}result[dimension]=[...groups.values()].sort((a,b)=>b.total-a.total||a.label.localeCompare(b.label,'ru'));}
 return result;
}

export function ticketOversightReport(db, actor, query, at = Date.now()) {
  if (!["admin", "manager"].includes(actor.role))
    throw businessError("Отчёт доступен диспетчеру и управляющему", 403);
  const propertyId = query.get("propertyId"),
    teamId = query.get("teamId"),
    assignedTo = query.get("assignedTo"),
    typeId = query.get("ticketTypeId"),
    from = query.get("from"),
    to = query.get("to"),
    clock = query.get("clock"),
    status=query.get('status'),sourceChannel=query.get('sourceChannel'),
    repeatBy = query.get("repeatBy") ?? "unit",
    includeMaintenance = query.get("includeMaintenance") === "true";
  if (
    [from, to].some((value) => value && !z.iso.date().safeParse(value).success)
  )
    throw businessError(
      "Укажите корректные даты",
      400,
      "INVALID_REPORT_PERIOD",
    );
  if (from && to && from > to)
    throw businessError(
      "Проверьте начало и конец периода",
      400,
      "INVALID_REPORT_PERIOD",
    );
  if (clock && !["all", "reaction", "completion"].includes(clock))
    throw businessError("Неизвестный вид срока", 400, "INVALID_REPORT_CLOCK");
  if (!["unit", "equipment", "category"].includes(repeatBy))
    throw businessError(
      "Неизвестная группировка повторных обращений",
      400,
      "INVALID_REPORT_GROUP",
    );
  const items = db.data.tickets
    .filter(
      (ticket) =>
        contextCan(db, actor, "workspace.read", "tickets", ticket.id) &&
        (!propertyId || ticket.property_id === propertyId) &&
        (!assignedTo || ticket.assigned_to === assignedTo) &&
        (!typeId || ticket.ticket_type_id === typeId) &&
        (!status||ticket.status===status)&&(!sourceChannel||ticket.source_channel===sourceChannel)&&
        (!from || ticket.created_at.slice(0, 10) >= from) &&
        (!to || ticket.created_at.slice(0, 10) <= to) &&
        (includeMaintenance || !ticket.maintenance_plan_id),
    )
    .map((ticket) => {
      const workflow = db.data.ticket_workflows.find(
          (row) => row.ticketId === ticket.id,
        ),
        type = ticket.ticket_type_snapshot;
      return {
        id: ticket.id,
        number: ticket.number,
        title: ticket.title,
        propertyId: ticket.property_id,
        propertyName: db.getById("properties", ticket.property_id)?.name ?? "—",
        unitId: ticket.unit_id,
        unitNumber: db.getById("units", ticket.unit_id)?.number ?? "—",
        equipmentId: ticket.equipment_id ?? null,
        equipmentName:
          db.getById("equipment", ticket.equipment_id)?.name ?? null,
        ticketTypeId: ticket.ticket_type_id ?? null,
        ticketTypeTitle:
          type?.title ?? ticketTypeTitles[ticket.category] ?? "Прочее",
        category: ticket.category,
        priority: ticket.priority,
        status: ticket.status,
        sourceChannel:ticket.source_channel??'web',
        teamId: workflow?.teamId ?? null,
        teamName: db.getById("service_teams", workflow?.teamId)?.name ?? null,
        assignedTo: ticket.assigned_to ?? null,
        assignedToName:
          db.getById("users", ticket.assigned_to)?.full_name ?? null,
        createdAt: ticket.created_at,
        sla: ticketSlaView(db, ticket, at),
        customFields: structuredClone(ticket.custom_fields ?? {}),
        fieldDefinitions: structuredClone(type?.fields ?? []),
        relations: ticketRelations(db, actor, ticket.id),
        history: db.data.ticket_history
          .filter(
            (row) =>
              row.ticket_id === ticket.id &&
              ["sla_changed", "sla_recalculated", "status_changed", "reopened"].includes(row.type),
          )
          .map((row) => ({
            id: row.id,
            type: row.type,
            reason: row.reason ?? null,
            actorName: db.getById("users", row.created_by)?.full_name ?? null,
            createdAt: row.created_at,
          })),
      };
    })
    .filter(
      (row) =>
        (!teamId || row.teamId === teamId) &&
        (clock !== "reaction" || row.sla.reaction?.overdue) &&
        (clock !== "completion" || row.sla.completion.overdue),
    );
  const grouped = new Map();
  for (const row of items) {
    if (repeatBy === "equipment" && !row.equipmentId) continue;
    const key = JSON.stringify([
      repeatBy,
      repeatBy === "unit"
        ? row.unitId
        : repeatBy === "equipment"
          ? row.equipmentId
          : row.category,
    ]);
    let group = grouped.get(key);
    if (!group) {
      group = {
        key,
        by: repeatBy,
        label:
          repeatBy === "unit"
            ? `${row.propertyName} · ${row.unitNumber}`
            : repeatBy === "equipment"
              ? (row.equipmentName ?? "Оборудование")
              : (ticketTypeTitles[row.category] ?? "Прочее"),
        unitId: repeatBy === "unit" ? row.unitId : null,
        equipmentId: repeatBy === "equipment" ? row.equipmentId : null,
        ticketTypeTitle:
          repeatBy === "category"
            ? (ticketTypeTitles[row.category] ?? "Прочее")
            : row.ticketTypeTitle,
        count: 0,
        ticketIds: [],
      };
      grouped.set(key, group);
    }
    group.count++;
    group.ticketIds.push(row.id);
  }
  return {
    items,
    groups:ticketStatistics(items),
    summary: {
      total: items.length,
      reactionOverdue: items.filter((row) => row.sla.reaction?.overdue).length,
      completionOverdue: items.filter((row) => row.sla.completion.overdue)
        .length,
      paused: items.filter((row) => row.sla.paused).length,
    },
    repeats: [...grouped.values()]
      .filter((row) => row.count > 1)
      .sort((a, b) => b.count - a.count),
  };
}
