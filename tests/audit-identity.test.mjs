import test from "node:test";
import assert from "node:assert/strict";
import { appendAudit } from "../apps/api/src/persistence/audit.js";
test("Audit records every ticket-keyed workflow and keeps raw entity identities for filters", () => {
  const before = {
    audit_log: [],
    ticket_workflows: [
      { ticketId: "ticket-1", state: "assigned" },
      { ticketId: "ticket-2", state: "assigned" },
    ],
    lease_followups: [{ leaseId: "lease-1", note: "Before" }],
  };
  const after = structuredClone(before);
  after.ticket_workflows[0].state = "in_progress";
  after.ticket_workflows[1].state = "paused";
  after.lease_followups[0].note = "After";
  appendAudit(before, after, {
    actor: { id: "manager-1", full_name: "Мария" },
    requestId: "request-1",
    source: "POST /api/tickets",
  });
  assert.equal(after.audit_log.length, 3);
  assert.deepEqual(
    after.audit_log
      .filter((x) => x.entityType === "ticket_workflows")
      .map((x) => x.entityId)
      .sort(),
    ["ticket-1", "ticket-2"],
  );
  assert.equal(
    after.audit_log.find((x) => x.entityType === "lease_followups").entityId,
    "lease-1",
  );
  assert.ok(
    after.audit_log.every(
      (x) =>
        x.actorId === "manager-1" &&
        x.changes.requestId === "request-1" &&
        x.createdAt,
    ),
  );
});
