import crypto from "node:crypto";
import { businessError, requiredRecord } from "./accounting.js";
import { contextCan } from "./context-access.js";
import { ticketCatalogFor } from "./ticket-catalog.js";
import { nextVersionTime } from "./version-time.js";
import { equipmentCoversUnit } from "./equipment-hierarchy.js";

const routeStates = ["registered", "assigned", "awaiting_approval", "refused"];
const publishedEstimate = (db, id) =>
  db.data.estimates.some(
    (row) =>
      row.ticketId === id &&
      ["submitted", "approved", "acted"].includes(row.status),
  );
export const canDispatchTicket = (db, actor, ticket) =>
  Boolean(
    actor &&
    ["admin", "manager"].includes(actor.role) &&
    contextCan(db, actor, "tickets.write", "tickets", ticket.id),
  );
function canBeNamedReviewer(db, user, ticket) {
  if (!user?.is_active || user.id === ticket.assigned_to) return false;
  if (user.role === "tenant") {
    return user.id === ticket.created_by &&
      contextCan(db, user, "tickets.accept", "tickets", ticket.id);
  }
  return ["admin", "manager"].includes(user.role) &&
    contextCan(db, user, "tickets.accept", "properties", ticket.property_id);
}

export function ticketRoutingOptions(db, actor, ticket, workflow) {
  if (!canDispatchTicket(db, actor, ticket)) return null;
  const onProperty = (user, permission) =>
    user.is_active === 1 &&
    contextCan(db, user, permission, "properties", ticket.property_id);
  return {
    locked:
      !routeStates.includes(workflow.state) || publishedEstimate(db, ticket.id),
    types: ticketCatalogFor(db, actor, { propertyId: ticket.property_id }),
    teams: db.data.service_teams
      .filter((row) => row.active && row.propertyId === ticket.property_id)
      .map(({ id, name, memberIds }) => ({ id, name, memberIds })),
    reviewers: db.data.users
      .filter(user => canBeNamedReviewer(db, user, ticket))
      .map(user => ({ id: user.id, fullName: user.full_name, isRequester: user.role === "tenant" })),
    assignees: db.data.users
      .filter(
        (user) => user.role === "worker" && onProperty(user, "tickets.write"),
      )
      .map((user) => ({ id: user.id, fullName: user.full_name })),
    equipment: db.data.equipment
      .filter(
        (row) =>
          row.propertyId === ticket.property_id &&
          equipmentCoversUnit(
            db,
            row,
            requiredRecord(db, "units", ticket.unit_id),
          ),
      )
      .map(({ id, name }) => ({ id, name })),
    services: db.data.service_catalog
      .filter(
        (row) =>
          row.propertyId === ticket.property_id &&
          (!row.unitId || row.unitId === ticket.unit_id) &&
          row.active,
      )
      .map(({ id, name }) => ({ id, name })),
  };
}

/** Override one ticket's route; its published type/catalog policy is retained. */
export function applyTicketRouting(
  db,
  current,
  next,
  payload,
  workflow,
  previous,
) {
  const explicit =
    Object.hasOwn(payload, "dispatchTeamId") ||
    Object.hasOwn(payload, "dispatchReviewerId");
  if (explicit) {
    const actor = payload.updatedBy
      ? db.getById("users", payload.updatedBy)
      : null;
    if (!canDispatchTicket(db, actor, current))
      throw businessError(
        "Назначение изменяет диспетчер объекта",
        403,
        "FORBIDDEN",
      );
    if (!payload.updatedAt || payload.updatedAt !== current.updated_at)
      throw businessError(
        "Заявка изменилась. Обновите карточку",
        409,
        "VERSION_CONFLICT",
      );
    next.updated_at = nextVersionTime(current.updated_at);
    if (payload.dispatchTeamId !== undefined)
      workflow.teamId = payload.dispatchTeamId;
    if (payload.dispatchReviewerId !== undefined)
      workflow.reviewerId = payload.dispatchReviewerId;
  }
  const changed =
    previous.teamId !== workflow.teamId ||
    previous.reviewerId !== workflow.reviewerId;
  if (!changed && !explicit) return;
  if (
    changed &&
    (!routeStates.includes(workflow.state) || publishedEstimate(db, current.id))
  )
    throw businessError(
      "Маршрут согласованной или начатой работы изменять нельзя",
      409,
      "TICKET_ROUTE_LOCKED",
    );
  if (workflow.teamId) {
    const team = requiredRecord(db, "service_teams", workflow.teamId);
    if (!team.active || team.propertyId !== next.property_id)
      throw businessError(
        "Служба недоступна на объекте заявки",
        409,
        "TICKET_TEAM_UNAVAILABLE",
      );
  }
  if (workflow.reviewerId) {
    const reviewer = requiredRecord(db, "users", workflow.reviewerId);
    if (!canBeNamedReviewer(db, reviewer, next))
      throw businessError(
        "Принимающий недоступен на объекте заявки",
        409,
        "TICKET_REVIEWER_UNAVAILABLE",
      );

  }
  if (!changed) return;
  workflow.updatedAt = nextVersionTime(workflow.updatedAt);
  const teamName = (id) =>
    id ? (db.getById("service_teams", id)?.name ?? "Служба") : "Не назначена";
  const reviewerName = (id) =>
    id ? (db.getById("users", id)?.full_name ?? "Сотрудник") : "Не назначен";
  db.data.ticket_history.push({
    id: crypto.randomUUID(),
    ticket_id: current.id,
    type: "routing_changed",
    from_status: null,
    to_status: null,
    reason: `Служба: ${teamName(previous.teamId)} → ${teamName(workflow.teamId)}. Принимающий: ${reviewerName(previous.reviewerId)} → ${reviewerName(workflow.reviewerId)}`,
    created_by: payload.updatedBy ?? null,
    created_at: next.updated_at,
  });
  const actor = payload.updatedBy
    ? db.getById("users", payload.updatedBy)
    : null;
  if (actor)
    db.audit(actor, "ticket_routing_changed", "tickets", current.id, {
      before: previous,
      after: { teamId: workflow.teamId, reviewerId: workflow.reviewerId },
    });
}
