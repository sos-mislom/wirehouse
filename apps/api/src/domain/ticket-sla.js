import crypto from "node:crypto";
import { businessError } from "./accounting.js";
import { ticketSlaHoursByPriority } from "../database/constants.js";
import { contextCan } from "./context-access.js";

const stamp = (value) => new Date(value ?? Date.now()).toISOString();
const millis = (value) => Date.parse(value);
const rowFor = (db, id) =>
  (db.data.ticket_sla_tracks ?? []).find((row) => row.ticketId === id);
const pausedMilliseconds = (row, until) =>
  row.pauses.reduce(
    (sum, pause) =>
      sum +
      Math.max(
        0,
        Math.min(millis(pause.endedAt ?? until), millis(until)) -
          millis(pause.startedAt),
      ),
    0,
  );
const dueAt = (base, row, until) =>
  new Date(millis(base) + pausedMilliseconds(row, until)).toISOString();

export function initializeTicketSla(
  db,
  ticket,
  workflow,
  at = ticket.created_at,
) {
  if (!ticket.ticket_type_snapshot || rowFor(db, ticket.id)) return;
  const sla = ticket.ticket_type_snapshot.sla,
    priority = ticket.priority;
  const row = {
    ticketId: ticket.id,
    reactionBaseDueAt: new Date(
      millis(at) + sla.reactionMinutes[priority] * 60000,
    ).toISOString(),
    completionBaseDueAt: ticket.sla_due_at,
    reactedAt: null,
    completedAt: null,
    closedAt: null,
    pauses: [],
    updatedAt: stamp(at),
  };
  (db.data.ticket_sla_tracks ??= []).push(row);
  synchronizeTicketSla(db, ticket, workflow, { at });
}

// Every interval is immutable once closed. A running pause freezes elapsed time;
// it never removes a breach that had already happened before that pause.
export function synchronizeTicketSla(
  db,
  ticket,
  workflow,
  { actor = null, action = "", reason = "", at = Date.now() } = {},
) {
  const row = rowFor(db, ticket.id);
  if (!row) return;
  const time = stamp(at),
    sla = ticket.ticket_type_snapshot.sla;
  if (
    !row.reactedAt &&
    actor &&
    actor.role !== "tenant" &&
    [
      "acknowledge",
      "assign",
      "start",
      "resume",
      "submit",
      "accept",
      "refuse",
    ].includes(action)
  )
    row.reactedAt = time;
  if (["completed", "resolved"].includes(ticket.status) && !row.completedAt)
    row.completedAt = time;
  else if (!["completed", "resolved", "closed"].includes(ticket.status))
    row.completedAt = null;
  if (ticket.status === "closed") row.closedAt ??= time;
  const state =
    sla.pauseStates.includes(workflow.state) && !row.closedAt
      ? workflow.state
      : null;
  const active = row.pauses.find((pause) => !pause.endedAt);
  if (active && active.state !== state) active.endedAt = time;
  if (state && (!active || active.endedAt))
    row.pauses.push({
      state,
      startedAt: time,
      endedAt: null,
      actorId: actor?.id ?? null,
      reason:
        reason?.trim() ||
        ({
          awaiting_approval: "Ожидание согласования",
          awaiting_acceptance: "Ожидание приёмки",
          refused: "Ожидание переназначения",
        }[state] ??
          "Приостановка"),
    });
  row.updatedAt = time;
  ticket.sla_due_at = dueAt(
    row.completionBaseDueAt,
    row,
    row.completedAt ?? row.closedAt ?? time,
  );
}

export function ticketSlaView(db, ticket, at = Date.now()) {
  const row = rowFor(db, ticket.id),
    time = stamp(at);
  if (!row)
    return {
      tracking: false,
      reaction: null,
      completion: {
        dueAt: ticket.sla_due_at,
        finishedAt: ticket.resolved_at ?? ticket.closed_at ?? null,
        overdue:
          millis(ticket.resolved_at ?? ticket.closed_at ?? time) >
          millis(ticket.sla_due_at),
        overdueMinutes: Math.max(
          0,
          (millis(ticket.resolved_at ?? ticket.closed_at ?? time) -
            millis(ticket.sla_due_at)) /
            60000,
        ),
      },
      paused: false,
      pauseReason: null,
      pauses: [],
    };
  const clock = (base, finishedAt) => {
    const until = finishedAt ?? time,
      due = dueAt(base, row, until);
    return {
      dueAt: due,
      finishedAt,
      overdue: millis(until) > millis(due),
      overdueMinutes: Math.max(0, (millis(until) - millis(due)) / 60000),
    };
  };
  const active = row.pauses.find((pause) => !pause.endedAt);
  return {
    tracking: true,
    reaction: clock(row.reactionBaseDueAt, row.reactedAt),
    completion: clock(row.completionBaseDueAt, row.completedAt ?? row.closedAt),
    paused: Boolean(active && !row.completedAt && !row.closedAt),
    pauseReason: active?.reason ?? null,
    pauses: structuredClone(row.pauses),
  };
}

// Reclassification uses the SLA captured when the ticket type was assigned.
// Keep finished reaction clocks and individually negotiated completion deadlines.
export function applyPrioritySla(db, current, next, automaticDeadline) {
  const track = rowFor(db, current.id);
  const created = millis(current.created_at);
  const policy = next.ticket_type_snapshot?.sla;
  if (track && !track.reactedAt && policy) {
    track.reactionBaseDueAt = stamp(created + policy.reactionMinutes[next.priority] * 60000);
  }
  if (!automaticDeadline) return;
  if (db.data.ticket_history.some(event => event.ticket_id === current.id && event.type === "sla_changed")) return;

  const oldMinutes = current.ticket_type_snapshot?.sla.completionMinutes[current.priority]
    ?? ticketSlaHoursByPriority[current.priority] * 60;
  const oldBase = track?.completionBaseDueAt ?? current.sla_due_at;
  if (oldBase && millis(oldBase) !== created + oldMinutes * 60000) return;

  const minutes = policy?.completionMinutes[next.priority] ?? ticketSlaHoursByPriority[next.priority] * 60;
  const deadline = stamp(created + minutes * 60000);
  next.sla_hours = minutes / 60;
  if (track) track.completionBaseDueAt = deadline;
  next.sla_due_at = track ? dueAt(deadline, track, next.updated_at) : deadline;
}

export function changeTicketDeadline(
  db,
  current,
  next,
  payload,
  actor,
  at = Date.now(),
) {
  const changed =
    next.sla_due_at !== current.sla_due_at ||
    next.sla_hours !== current.sla_hours;
  if (!changed) return;
  // Internal import/system callers retain their trusted contract. HTTP always
  // supplies the authenticated actor; clients cannot send updatedBy themselves.
  if (
    actor &&
    (!["admin", "manager"].includes(actor.role) ||
      !contextCan(db, actor, "tickets.write", "tickets", current.id))
  )
    throw businessError(
      "Срок меняет диспетчер или управляющий",
      403,
      "FORBIDDEN",
    );
  if (actor && !payload.reason?.trim())
    throw businessError(
      "Укажите причину изменения срока",
      400,
      "DEADLINE_REASON_REQUIRED",
    );
  const row = rowFor(db, current.id);
  if (!row) return;
  const time = stamp(at),
    paused = pausedMilliseconds(row, row.completedAt ?? time);
  const requested =
    payload.slaDueAt ??
    new Date(
      millis(current.created_at) + Number(next.sla_hours) * 3600000 + paused,
    ).toISOString();
  row.completionBaseDueAt = new Date(millis(requested) - paused).toISOString();
  row.updatedAt = time;
  next.sla_due_at = requested;
}

export function overdueTicketFacts(db, at = Date.now()) {
  const results = [];
  for (const ticket of db.data.tickets) {
    const row = rowFor(db, ticket.id);
    if (!row || ["closed", "rejected"].includes(ticket.status)) continue;
    const view = ticketSlaView(db, ticket, at),
      policy = ticket.ticket_type_snapshot.sla;
    for (const clock of ["reaction", "completion"]) {
      const metric = view[clock];
      if (
        !metric?.overdue ||
        metric.finishedAt ||
        !policy[
          clock === "reaction" ? "escalateReaction" : "escalateCompletion"
        ]
      )
        continue;
      const key = `${ticket.id}:${clock}:${row[clock === "reaction" ? "reactionBaseDueAt" : "completionBaseDueAt"]}`;
      if ((db.data.ticket_sla_escalations ?? []).some((row) => row.key === key))
        continue;
      const fact = {
        id: crypto.randomUUID(),
        ticketId: ticket.id,
        key,
        clock,
        dueAt: metric.dueAt,
        createdAt: stamp(at),
      };
      (db.data.ticket_sla_escalations ??= []).push(fact);
      results.push({ ticket, fact });
    }
  }
  return results;
}
