import { businessError, requiredRecord } from "./accounting.js";
import { contextCan, requireContext } from "./context-access.js";
import { nextVersionTime } from "./version-time.js";
import crypto from "node:crypto";

export function ticketRelations(db, actor, ticketId) {
  const ticket = requiredRecord(db, "tickets", ticketId);
  const visible = (row) =>
    row &&
    contextCan(db, actor, "workspace.read", "tickets", row.id) &&
    (actor.role !== "worker" || row.assigned_to === actor.id);
  const dto = (row) => ({
    id: row.id,
    number: row.number,
    title: row.title,
    status: row.status,
    kind: row.parent_relation ?? "parent",
  });
  const parent = db.data.tickets.find(
    (row) => row.id === ticket.parent_ticket_id,
  );
  return {
    parent: visible(parent)
      ? { ...dto(parent), kind: ticket.parent_relation ?? "parent" }
      : null,
    children: db.data.tickets
      .filter((row) => row.parent_ticket_id === ticket.id && visible(row))
      .map(dto),
  };
}
export function linkParentTicket(db, actor, id, body) {
  if (!["admin", "manager"].includes(actor.role))
    throw businessError("Связи настраивает диспетчер или управляющий", 403);
  const ticket = requiredRecord(db, "tickets", id);
  requireContext(db, actor, "tickets.write", "tickets", id);
  if (body.updatedAt !== ticket.updated_at)
    throw businessError(
      "Заявка изменилась. Обновите карточку",
      409,
      "VERSION_CONFLICT",
    );
  if (body.parentId === id)
    throw businessError(
      "Заявка не может ссылаться на себя",
      409,
      "TICKET_LINK_CYCLE",
    );
  if (body.parentId) {
    const parent = requiredRecord(db, "tickets", body.parentId);
    requireContext(db, actor, "tickets.write", "tickets", parent.id);
    if (
      parent.property_id !== ticket.property_id ||
      parent.tenant_id !== ticket.tenant_id
    )
      throw businessError(
        "Выберите заявку того же объекта и арендатора",
        409,
        "TICKET_LINK_CONTEXT",
      );
    const visited = new Set([id]);
    let next = parent;
    while (next) {
      if (visited.has(next.id))
        throw businessError(
          "Такая связь создаст цикл",
          409,
          "TICKET_LINK_CYCLE",
        );
      visited.add(next.id);
      next = db.data.tickets.find((row) => row.id === next.parent_ticket_id);
    }
  }
  const previous = ticket.parent_ticket_id ?? null;
  ticket.parent_ticket_id = body.parentId;
  ticket.parent_relation = body.parentId ? body.kind : null;
  ticket.updated_at = nextVersionTime(ticket.updated_at);
  db.data.ticket_history.push({
    id: crypto.randomUUID(),
    ticket_id: ticket.id,
    type: "relationship_changed",
    from_status: null,
    to_status: null,
    reason: body.reason,
    created_by: actor.id,
    created_at: ticket.updated_at,
  });
  db.audit(actor, "ticket_parent_changed", "tickets", ticket.id, {
    previousParentId: previous,
    parentId: body.parentId,
    kind: body.kind,
    reason: body.reason,
  });
  return ticketRelations(db, actor, id);
}
