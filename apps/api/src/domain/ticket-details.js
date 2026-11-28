import { contextCan } from "./context-access.js";

// These fields project the persisted transition facts. Unknown legacy times
// remain null; a creation/closure timestamp is never substituted for work time.
export function ticketExecutionFor(db, ticketId) {
  const ticket = db.getById("tickets", ticketId);
  if (!ticket) return { startedAt: null, completedAt: null };
  const history = db.data.ticket_history.filter(
    (row) => row.ticket_id === ticketId,
  );
  const decisions = db.data.ticket_decisions.filter(
    (row) => row.ticketId === ticketId,
  );
  const starts = history
    .filter((row) => row.to_status === "in_progress")
    .map((row) => row.created_at);
  starts.push(
    ...decisions
      .filter((row) => row.action === "start")
      .map((row) => row.createdAt),
  );
  const startedAt = starts.filter(Boolean).sort()[0] ?? null;
  let completedAt = null;
  if (["completed", "resolved", "closed"].includes(ticket.status)) {
    const workflow = db.data.ticket_workflows.find(
      (row) => row.ticketId === ticketId,
    );
    const submissions = decisions
      .filter(
        (row) =>
          row.action === "submit" &&
          (!workflow || row.resultVersion === workflow.resultVersion),
      )
      .map((row) => row.createdAt);
    const completed = history
      .filter((row) => ["completed", "resolved"].includes(row.to_status))
      .map((row) => row.created_at);
    completedAt =
      (submissions.length ? submissions : completed)
        .filter(Boolean)
        .sort()
        .at(-1) ??
      ticket.resolved_at ??
      null;
  }
  return { startedAt, completedAt };
}

export function ticketContactsFor(db, actor, ticket, workflow) {
  if (
    !contextCan(db, actor, "workspace.read", "tickets", ticket.id) ||
    (actor.role === "worker" && ticket.assigned_to !== actor.id)
  )
    return [];
  const creator = ticket.created_by
    ? db.getById("users", ticket.created_by)
    : null;
  const tenant = ticket.tenant_id
    ? db.getById("tenants", ticket.tenant_id)
    : null;
  const contacts = [];
  if (tenant || creator)
    contacts.push({
      role: "requester",
      name:
        creator?.full_name ??
        tenant?.contact_name ??
        tenant?.name ??
        "Заявитель",
      phone: creator?.phone || tenant?.phone || null,
      email: creator?.email || tenant?.email || null,
    });
  for (const [role, id] of [
    ["executor", ticket.assigned_to],
    ["reviewer", workflow.reviewerId],
  ]) {
    const person = id ? db.getById("users", id) : null;
    if (person)
      contacts.push({
        role,
        name: person.full_name,
        phone: person.phone || null,
        email: person.email || null,
      });
  }
  return contacts;
}
