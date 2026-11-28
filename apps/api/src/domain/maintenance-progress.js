import crypto from "node:crypto";
import { nextVersionTime } from "./version-time.js";
import { requireContext, contextCan } from "./context-access.js";
import { businessError, requiredRecord } from "./accounting.js";
import { canSeeProperty } from "./context-access.js";
import { requireDate } from "../../../../packages/contracts/src/domain.js";
import { parseDto } from "../http/body.js";
import { maintenanceReportFilter } from "../../../../packages/contracts/src/maintenance-progress.ts";
export function changeMaintenanceTask(db, actor, id, body) {
  const ticket = requiredRecord(db, "tickets", id);
  if (!ticket.maintenance_plan_id)
    throw businessError("Заявка не является заданием ППР");
  requireContext(
    db,
    actor,
    body.toDate ? "maintenance.write" : "tickets.write",
    "tickets",
    id,
  );
  if (
    actor.role === "tenant" ||
    (actor.role === "worker" && ticket.assigned_to !== actor.id)
  )
    throw businessError("Замечание вносит назначенный сотрудник", 403);
  if (ticket.updated_at !== body.updatedAt)
    throw businessError("Задание изменено. Обновите данные.", 409);
  if (
    body.toDate &&
    ["completed", "closed", "rejected", "resolved"].includes(ticket.status)
  )
    throw businessError("Задание уже завершено", 409);
  if (body.toDate && Date.parse(body.toDate) === Date.parse(ticket.sla_due_at))
    throw businessError(
      "Новый срок совпадает с текущим. Для замечания оставьте срок пустым",
      409,
    );
  const stamp = nextVersionTime(ticket.updated_at),
    fromDate = ticket.sla_due_at;
  db.data.maintenance_changes.push({
    id: crypto.randomUUID(),
    ticketId: id,
    actorId: actor.id,
    reason: body.reason,
    remark: body.remark,
    fromDate: body.toDate ? fromDate : null,
    toDate: body.toDate,
    createdAt: stamp,
  });
  if (body.toDate) ticket.sla_due_at = body.toDate;
  ticket.updated_at = stamp;
  return ticket;
}
export function maintenanceOptions(db, actor) {
  if (actor.role === "tenant")
    throw businessError("Отчет ППР доступен сотрудникам", 403);
  const properties = db.data.properties.filter(
    (p) =>
      canSeeProperty(db, actor, p.id) &&
      contextCan(db, actor, "workspace.read", "properties", p.id),
  );
  const propertyIds = new Set(properties.map((p) => p.id));
  return {
    properties: properties.map((p) => ({ id: p.id, name: p.name })),
    teams: db.data.service_teams
      .filter((t) => propertyIds.has(t.propertyId))
      .map((t) => ({
        id: t.id,
        name: t.name,
        propertyId: t.propertyId,
        active: t.active,
      })),
  };
}
function totals(items) {
  const completed = items.filter((t) => t.completedAt).length;
  return {
    planned: items.length,
    completed,
    overdue: items.filter((t) => t.overdue).length,
    rescheduled: items.filter((t) => t.changes.some((c) => c.toDate)).length,
    completionPercent: items.length
      ? Math.round((completed / items.length) * 1000) / 10
      : 0,
    actualHours:
      Math.round(items.reduce((sum, t) => sum + t.actualHours, 0) * 1000) /
      1000,
  };
}
function groups(items, idKey, nameKey, empty) {
  const ids = [...new Set(items.map((i) => i[idKey]))];
  return ids.map((id) => {
    const group = items.filter((i) => i[idKey] === id);
    return { id, name: group[0][nameKey] || empty, ...totals(group) };
  });
}
export function maintenanceProgress(db, actor, input = {}) {
  const filters = parseDto(maintenanceReportFilter, input);
  const options = maintenanceOptions(db, actor);
  if (filters.from) requireDate(filters.from, "Начало периода");
  if (filters.to) requireDate(filters.to, "Конец периода");
  if (filters.from && filters.to && filters.from > filters.to)
    throw businessError("Конец периода раньше начала");
  if (
    filters.propertyId &&
    !options.properties.some((p) => p.id === filters.propertyId)
  )
    throw businessError("Объект недоступен", 403);
  if (
    filters.teamId &&
    filters.teamId !== "unassigned" &&
    !options.teams.some((t) => t.id === filters.teamId)
  )
    throw businessError("Служба недоступна", 403);
  const items = db.data.tickets
    .filter(
      (t) =>
        t.maintenance_plan_id &&
        (actor.role !== "worker" || t.assigned_to === actor.id) &&
        contextCan(db, actor, "workspace.read", "tickets", t.id),
    )
    .map((t) => {
      const workflow = db.data.ticket_workflows.find(
        (w) => w.ticketId === t.id,
      );
      const team = workflow?.teamId
        ? db.getById("service_teams", workflow.teamId)
        : null;
      return {
        ticketId: t.id,
        number: t.number,
        title: t.title,
        planId: t.maintenance_plan_id,
        propertyId: t.property_id,
        propertyName: db.getById("properties", t.property_id)?.name ?? "",
        teamId: team?.id ?? null,
        teamName: team?.name ?? null,
        equipmentName: t.equipment_id
          ? (db.getById("equipment", t.equipment_id)?.name ?? null)
          : null,
        assignedToName: t.assigned_to
          ? (db.getById("users", t.assigned_to)?.full_name ?? null)
          : null,
        plannedOn: t.maintenance_date || "",
        dueAt: t.sla_due_at,
        completedAt: ["completed", "closed", "resolved"].includes(t.status)
          ? t.resolved_at
          : null,
        status: t.status,
        actualHours:
          Math.round(
            (t.work_logs ?? []).reduce(
              (sum, log) => sum + (Number(log.hours) || 0),
              0,
            ) * 1000,
          ) / 1000,
        capabilities: {
          reschedule:
            actor.role !== "tenant" &&
            !["completed", "closed", "rejected", "resolved"].includes(
              t.status,
            ) &&
            contextCan(db, actor, "maintenance.write", "tickets", t.id),
          remark:
            actor.role !== "tenant" &&
            contextCan(db, actor, "tickets.write", "tickets", t.id),
        },
        updatedAt: t.updated_at,
        overdue:
          !["completed", "closed", "resolved", "rejected"].includes(t.status) &&
          t.sla_due_at < new Date().toISOString(),
        changes: db.data.maintenance_changes.filter((c) => c.ticketId === t.id),
      };
    })
    .filter(
      (t) =>
        (!filters.propertyId || t.propertyId === filters.propertyId) &&
        (!filters.teamId ||
          (filters.teamId === "unassigned"
            ? !t.teamId
            : t.teamId === filters.teamId)) &&
        (!filters.from || t.plannedOn >= filters.from) &&
        (!filters.to || t.plannedOn <= filters.to),
    )
    .sort(
      (a, b) =>
        a.plannedOn.localeCompare(b.plannedOn) ||
        a.number.localeCompare(b.number),
    );
  return {
    items,
    summary: totals(items),
    byProperty: groups(items, "propertyId", "propertyName", "Без объекта"),
    byTeam: groups(items, "teamId", "teamName", "Без службы"),
    filters,
    options,
  };
}
