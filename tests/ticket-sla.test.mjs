import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import {
  initializeTicketSla,
  synchronizeTicketSla,
  ticketSlaView,
  overdueTicketFacts,
  changeTicketDeadline,
} from "../apps/api/src/domain/ticket-sla.js";
import {
  ticketRelations,
  linkParentTicket,
} from "../apps/api/src/domain/ticket-links.js";

function prepared(t) {
  const f = fixture();
  t.after(f.cleanup);
  const ticket = f.db.createTicket({
      unitId: f.unit.id,
      tenantId: f.tenant.id,
      category: "other",
      priority: "medium",
      title: "Осмотр",
      description: "Осмотр",
      createdBy: f.manager.id,
      assignedTo: f.worker.id,
    }),
    row = f.db.data.tickets.find((row) => row.id === ticket.id),
    workflow = f.db.data.ticket_workflows.find(
      (row) => row.ticketId === ticket.id,
    );
  row.created_at = "2026-11-29T10:00:00.000Z";
  row.sla_due_at = "2026-11-29T11:00:00.000Z";
  row.ticket_type_snapshot.sla.reactionMinutes.medium = 15;
  f.db.data.ticket_sla_tracks = f.db.data.ticket_sla_tracks.filter(
    (track) => track.ticketId !== row.id,
  );
  initializeTicketSla(f.db, row, workflow);
  return { ...f, row, workflow };
}
test("Reaction/completion clocks freeze on exact pause intersections and keep the first response across returns", (t) => {
  const f = prepared(t);
  assert.equal(
    ticketSlaView(f.db, f.row, "2026-11-29T10:10:00Z").reaction.overdue,
    false,
  );
  synchronizeTicketSla(
    f.db,
    f.row,
    { ...f.workflow, state: "paused" },
    {
      actor: f.worker,
      action: "pause",
      reason: "Нет доступа",
      at: "2026-11-29T10:10:00Z",
    },
  );
  assert.equal(
    ticketSlaView(f.db, f.row, "2026-11-29T11:10:00Z").reaction.dueAt,
    "2026-11-29T11:15:00.000Z",
  );
  synchronizeTicketSla(
    f.db,
    f.row,
    { ...f.workflow, state: "in_progress" },
    { actor: f.worker, action: "resume", at: "2026-11-29T11:10:00Z" },
  );
  const reaction = ticketSlaView(f.db, f.row, "2026-11-29T11:20:00Z").reaction;
  assert.equal(reaction.finishedAt, "2026-11-29T11:10:00.000Z");
  assert.equal(reaction.overdue, false);
  f.row.status = "completed";
  synchronizeTicketSla(
    f.db,
    f.row,
    { ...f.workflow, state: "awaiting_acceptance" },
    { actor: f.worker, action: "submit", at: "2026-11-29T11:30:00Z" },
  );
  assert.equal(
    ticketSlaView(f.db, f.row, "2026-11-29T13:00:00Z").completion.finishedAt,
    "2026-11-29T11:30:00.000Z",
  );
  f.row.status = "in_progress";
  synchronizeTicketSla(
    f.db,
    f.row,
    { ...f.workflow, state: "in_progress" },
    {
      actor: f.manager,
      action: "return",
      reason: "Проверить повторно",
      at: "2026-11-29T13:00:00Z",
    },
  );
  const view = ticketSlaView(f.db, f.row, "2026-11-29T13:20:00Z");
  assert.equal(view.reaction.finishedAt, reaction.finishedAt);
  assert.equal(view.completion.finishedAt, null);
  assert.equal(view.completion.dueAt, "2026-11-29T13:30:00.000Z");
  assert.equal(view.completion.overdue, false);
});
test("Already breached pause does not erase lateness; escalation deduplicates and deadline edits require a trusted reason", (t) => {
  const f = prepared(t),
    at = "2026-11-29T10:20:00Z";
  synchronizeTicketSla(
    f.db,
    f.row,
    { ...f.workflow, state: "paused" },
    { actor: f.worker, action: "pause", reason: "Нужен допуск", at },
  );
  assert.equal(
    ticketSlaView(f.db, f.row, "2026-11-29T12:00:00Z").reaction.overdueMinutes,
    5,
  );
  const facts = overdueTicketFacts(f.db, "2026-11-29T12:00:00Z");
  assert.equal(facts.length, 1);
  assert.equal(facts[0].fact.clock, "reaction");
  assert.equal(overdueTicketFacts(f.db, "2026-11-29T12:01:00Z").length, 0);
  const next = { ...f.row, sla_due_at: "2026-11-30T10:00:00.000Z" };
  assert.throws(
    () =>
      changeTicketDeadline(
        f.db,
        f.row,
        next,
        { slaDueAt: next.sla_due_at },
        f.manager,
      ),
    (e) => e.code === "DEADLINE_REASON_REQUIRED",
  );
  assert.throws(
    () =>
      changeTicketDeadline(
        f.db,
        f.row,
        next,
        { reason: "Перенос", slaDueAt: next.sla_due_at },
        f.worker,
      ),
    (e) => e.status === 403,
  );
  changeTicketDeadline(
    f.db,
    f.row,
    next,
    { reason: "Ожидаем деталь", slaDueAt: next.sla_due_at },
    f.manager,
    "2026-11-29T12:00:00Z",
  );
  assert.equal(
    ticketSlaView(f.db, next, "2026-11-29T12:00:00Z").completion.dueAt,
    next.sla_due_at,
  );
});
test("Parent/repeat links are reciprocal, scoped, optimistic and cannot form cycles", (t) => {
  const f = prepared(t),
    make = () =>
      f.db.createTicket({
        unitId: f.unit.id,
        tenantId: f.tenant.id,
        category: "other",
        priority: "medium",
        title: "Повторный осмотр",
        description: "Осмотр",
        createdBy: f.manager.id,
      });
  const child = make();
  linkParentTicket(f.db, f.manager, child.id, {
    updatedAt: child.updated_at,
    parentId: f.row.id,
    kind: "repeat",
    reason: "Повторное обращение",
  });
  assert.equal(
    ticketRelations(f.db, f.manager, f.row.id).children[0].id,
    child.id,
  );
  assert.equal(ticketRelations(f.db, f.manager, child.id).parent.id, f.row.id);
  assert.throws(
    () =>
      linkParentTicket(f.db, f.manager, f.row.id, {
        updatedAt: f.row.updated_at,
        parentId: child.id,
        kind: "parent",
        reason: "Связь",
      }),
    (e) => e.code === "TICKET_LINK_CYCLE",
  );
  assert.throws(
    () =>
      linkParentTicket(f.db, f.worker, f.row.id, {
        updatedAt: f.row.updated_at,
        parentId: null,
        kind: "parent",
        reason: "Связь",
      }),
    (e) => e.status === 403,
  );
});

test("Priority keeps a negotiated completion date and an already completed reaction", (t) => {
  const f = prepared(t);
  synchronizeTicketSla(f.db, f.row, f.workflow, {
    actor: f.manager, action: "acknowledge", at: "2026-11-29T10:12:00Z"
  });
  const due = "2026-12-01T10:00:00.000Z";
  const update = changes => f.db.updateTicket(f.row.id, { updatedAt:f.row.updated_at, updatedBy:f.manager.id, ...changes });
  update({slaDueAt: due, reason:"Согласованный срок"});
  const before = ticketSlaView(f.db, f.row);
  update({priority:"urgent"});
  const after = ticketSlaView(f.db, f.row);
  assert.deepEqual(after.reaction, before.reaction);
  assert.equal(after.completion.dueAt, due);
  f.row.status = "closed";
  assert.throws(() => update({priority:"low"}), {code:"TICKET_PRIORITY_LOCKED"});
});
