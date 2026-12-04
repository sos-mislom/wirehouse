import crypto from "node:crypto";
import { businessError, requiredRecord } from "./accounting.js";
import { nextVersionTime } from "./version-time.js";
import { canDispatchTicket } from "./ticket-routing.js";
import { isOpenTicket } from "../../../../packages/contracts/src/domain.js";

const editableStates = new Set(["registered", "assigned", "awaiting_approval", "refused", "in_progress", "paused"]);

export function canPlanTicketWork(db, actor, ticket, workflow) {
  return canDispatchTicket(db, actor, ticket) && isOpenTicket(ticket.status) &&
    !ticket.maintenance_plan_id && editableStates.has(workflow.state) &&
    workflow.approvedVersion == null && !workflow.estimateId &&
    !db.data.estimates.some(row => row.ticketId === ticket.id && ["submitted", "approved", "acted"].includes(row.status));
}

export function saveTicketWorkRequirements(db, actor, id, body) {
  const ticket = requiredRecord(db, "tickets", id);
  const workflow = db.data.ticket_workflows.find(row => row.ticketId === id);
  if (!canDispatchTicket(db, actor, ticket))
    throw businessError("План работы меняет диспетчер объекта", 403);
  if (!workflow || !canPlanTicketWork(db, actor, ticket, workflow))
    throw businessError("Требования этой работы закреплены регламентом, согласованием или результатом", 409);
  const plan = body.workRequirements;
  if (ticket.updated_at !== body.updatedAt || workflow.updatedAt !== plan.workflowUpdatedAt)
    throw businessError("Заявка изменилась. Обновите план работы", 409, "VERSION_CONFLICT");
  if (!workflow.requireBeforePhoto && plan.requireBeforePhoto &&
      (["in_progress", "paused"].includes(workflow.state) || db.data.ticket_decisions.some(row => row.ticketId === id && row.action === "start")))
    throw businessError("После начала работы нельзя потребовать фотографию до начала", 409);

  const previous = ticket.checklist_items ?? [];
  const available = new Map(previous.map(item => [item.id, item]));
  const next = plan.items.map(({ id: itemId, label }) => {
    if (itemId === null) return { id: crypto.randomUUID(), label, required: true,
      completed: false, completed_at: null, completed_by: null, completed_by_name: null };
    const item = available.get(itemId);
    if (!item) throw businessError("Пункт повторяется или отсутствует в этой заявке", 400);
    available.delete(itemId);
    if (item.completed && item.label !== label) throw businessError("Выполненный пункт нельзя переименовать", 409);
    return { ...item, label };
  });
  if ([...available.values()].some(item => item.completed))
    throw businessError("Выполненный пункт нельзя удалить", 409);
  const summarize = (items, before, after) => ({
    items: items.map(({ id, label, required }) => ({ id, label, required })),
    requireBeforePhoto: before, requireAfterPhoto: after,
  });
  const before = summarize(previous, workflow.requireBeforePhoto, workflow.requireAfterPhoto);
  const after = summarize(next, plan.requireBeforePhoto, plan.requireAfterPhoto);
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  ticket.checklist_items = next;
  ticket.updated_at = nextVersionTime(ticket.updated_at);
  workflow.requireBeforePhoto = plan.requireBeforePhoto;
  workflow.requireAfterPhoto = plan.requireAfterPhoto;
  workflow.updatedAt = nextVersionTime(workflow.updatedAt);
  db.data.ticket_history.push({ id: crypto.randomUUID(), ticket_id: id, type: "work_requirements_changed",
    from_status: null, to_status: null, reason: body.reason, created_by: actor.id, created_at: ticket.updated_at });
  db.audit(actor, "ticket_work_requirements_changed", "tickets", id, { before, after, reason: body.reason });
  return true;
}
