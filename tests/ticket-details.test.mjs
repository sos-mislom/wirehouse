import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import {
  decideTicket,
  workflowFor,
} from "../apps/api/src/domain/ticket-workflow.js";
import {
  ticketExecutionFor,
  ticketContactsFor,
} from "../apps/api/src/domain/ticket-details.js";

test("Separate work timestamps use durable facts, retain first start through pauses and clear an obsolete completion on return", () => {
  const f = fixture();
  try {
    const t = f.db.createTicket({
      unitId: f.unit.id,
      createdBy: f.admin.id,
      assignedTo: f.worker.id,
      category: "other",
      priority: "medium",
      title: "Время работы",
      description: "Проверка",
    });
    const act = (actor, action, reason = "") =>
      f.db.transaction(() =>
        decideTicket(f.db, actor, t.id, {
          action,
          reason,
          updatedAt: workflowFor(f.db, t.id).updatedAt,
        }),
      );
    assert.deepEqual(ticketExecutionFor(f.db, t.id), {
      startedAt: null,
      completedAt: null,
    });
    act(f.worker, "start");
    const first = ticketExecutionFor(f.db, t.id).startedAt;
    assert.ok(first);
    act(f.worker, "pause", "Ожидание доступа");
    act(f.worker, "resume");
    assert.equal(ticketExecutionFor(f.db, t.id).startedAt, first);
    for (const i of f.db
      .getTicket(t.id)
      .checklist_items.filter((x) => x.required))
      f.db.updateTicketChecklistItem(t.id, i.id, {
        completed: true,
        completedBy: f.worker.id,
      });
    act(f.worker, "submit");
    assert.ok(ticketExecutionFor(f.db, t.id).completedAt);
    act(f.manager, "return", "Исправить замечания");
    assert.equal(ticketExecutionFor(f.db, t.id).completedAt, null);
    act(f.worker, "submit");
    act(f.manager, "accept");
    act(f.worker, "close");
    assert.equal(ticketExecutionFor(f.db, t.id).startedAt, first);
    assert.ok(ticketExecutionFor(f.db, t.id).completedAt);
  } finally {
    f.cleanup();
  }
});
test("Contacts expose only necessary fields for the assigned task and deny another worker/property", () => {
  const f = fixture();
  try {
    const tenant = f.db.getTenantPortalUser(f.tenant.id);
    const t = f.db.createTicket({
      unitId: f.unit.id,
      tenantId: f.tenant.id,
      leaseId: f.lease.id,
      createdBy: tenant.id,
      assignedTo: f.worker.id,
      category: "other",
      priority: "medium",
      title: "Контакты",
      description: "Проверка",
    });
    const w = workflowFor(f.db, t.id);
    const contacts = ticketContactsFor(f.db, f.worker, t, w);
    assert.equal(
      contacts.find((x) => x.role === "requester").phone,
      f.tenant.phone,
    );
    assert.ok(
      contacts.every(
        (x) => Object.keys(x).sort().join(",") === "email,name,phone,role",
      ),
    );
    assert.deepEqual(
      ticketContactsFor(f.db, { ...f.worker, id: "foreign-worker" }, t, w),
      [],
    );
    const foreign = f.db.createUser({
      fullName: "Другой диспетчер",
      email: "other-dispatcher@test.local",
      password: "test-password-123",
      role: "manager",
      propertyId: f.other.id,
    });
    assert.deepEqual(ticketContactsFor(f.db, foreign, t, w), []);
  } finally {
    f.cleanup();
  }
});
