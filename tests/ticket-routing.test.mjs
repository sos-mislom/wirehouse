import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { routingFixture } from "./ticket-routing-fixture.mjs";
import { ticketRoutingOptions } from "../apps/api/src/domain/ticket-routing.js";
import { decideTicket, workflowFor } from "../apps/api/src/domain/ticket-workflow.js";
import {
  ticketUpdate,
  ticketCreate,
} from "../packages/contracts/src/requests.ts";

test("Dispatcher assigns a service/reviewer/worker atomically, preserving type snapshot and recording human history", (t) => {
  const f = routingFixture();
  t.after(f.cleanup);
  const old = structuredClone(f.ticket.ticket_type_snapshot);
  const changed = f.db.transaction(() =>
    f.db.updateTicket(f.ticket.id, {
      dispatchTeamId: f.otherTeam.id,
      dispatchReviewerId: f.reviewer.id,
      assignedTo: f.second.id,
      updatedAt: f.ticket.updated_at,
      updatedBy: f.manager.id,
    }),
  );
  const w = workflowFor(f.db, f.ticket.id);
  assert.equal(w.teamId, f.otherTeam.id);
  assert.equal(w.reviewerId, f.reviewer.id);
  assert.equal(changed.assigned_to, f.second.id);
  assert.deepEqual(changed.ticket_type_snapshot, old);
  const history = f.db.listTicketHistory(f.ticket.id);
  assert.ok(
    history.some(
      (x) =>
        x.type === "routing_changed" &&
        x.reason.includes("Механическая служба") &&
        x.reason.includes("Принимающий инженер"),
    ),
  );
  assert.ok(
    history.some(
      (x) => x.type === "assignment_changed" && x.reason.includes("Механик"),
    ),
  );
  assert.ok(
    f.db.data.audit_log.some((x) => x.action === "ticket_routing_changed"),
  );
});
test("Routing override is role/property/version scoped and rejects an out-of-team worker without partial changes", (t) => {
  const f = routingFixture();
  t.after(f.cleanup);
  const base = {
    dispatchTeamId: f.otherTeam.id,
    dispatchReviewerId: f.reviewer.id,
    updatedAt: f.ticket.updated_at,
    updatedBy: f.manager.id,
  };
  const deny = (body, code) => {
    const before = structuredClone(f.db.data);
    assert.throws(
      () =>
        f.db.transaction(() =>
          f.db.updateTicket(f.ticket.id, { ...base, ...body }),
        ),
      (e) => !code || e.code === code,
    );
    assert.deepEqual(f.db.data, before);
  };
  deny({ updatedBy: f.worker.id }, "FORBIDDEN");
  deny({ updatedAt: undefined }, "VERSION_CONFLICT");
  deny({ updatedAt: "2020-01-01T00:00:00Z" }, "VERSION_CONFLICT");
  deny({ assignedTo: f.worker.id });
  f.db.getById("service_teams", f.otherTeam.id).propertyId = f.other.id;
  deny({ assignedTo: f.second.id }, "TICKET_TEAM_UNAVAILABLE");
  f.db.getById("service_teams", f.otherTeam.id).propertyId = f.property.id;
  f.db.getById("users", f.reviewer.id).is_active = 0;
  deny({ assignedTo: f.second.id }, "TICKET_REVIEWER_UNAVAILABLE");
});
test("Started and published-estimate routes are immutable while the normal dispatcher options are property scoped", (t) => {
  const f = routingFixture();
  t.after(f.cleanup);
  const w = workflowFor(f.db, f.ticket.id),
    payload = {
      dispatchTeamId: f.team.id,
      dispatchReviewerId: f.manager.id,
      updatedAt: f.ticket.updated_at,
      updatedBy: f.manager.id,
    };
  w.state = "in_progress";
  assert.equal(
    ticketRoutingOptions(
      f.db,
      f.manager,
      f.db.getById("tickets", f.ticket.id),
      w,
    ).locked,
    true,
  );
  assert.throws(
    () => f.db.transaction(() => f.db.updateTicket(f.ticket.id, payload)),
    (e) => e.code === "TICKET_ROUTE_LOCKED",
  );
  workflowFor(f.db, f.ticket.id).state = "assigned";
  f.db.data.estimates.push({
    id: crypto.randomUUID(),
    ticketId: f.ticket.id,
    status: "submitted",
  });
  assert.throws(
    () => f.db.transaction(() => f.db.updateTicket(f.ticket.id, payload)),
    (e) => e.code === "TICKET_ROUTE_LOCKED",
  );
  assert.equal(
    ticketRoutingOptions(
      f.db,
      f.worker,
      f.db.getById("tickets", f.ticket.id),
      w,
    ),
    null,
  );
  const options = ticketRoutingOptions(
    f.db,
    f.manager,
    f.db.getById("tickets", f.ticket.id),
    w,
  );
  assert.deepEqual(
    new Set(options.assignees.map((x) => x.id)),
    new Set([f.worker.id, f.second.id]),
  );
  assert.ok(options.types.every((x) => x.propertyId === f.property.id));
});
test("Reclassification can apply an explicit final route before validating the new assignee, without changing catalog defaults", (t) => {
  const f = routingFixture();
  t.after(f.cleanup);
  const type = f.db.data.ticket_types.find(
    (x) => x.baseCategory === "gates_ramps",
  );
  type.teamId = f.team.id;
  type.reviewerId = f.manager.id;
  const changed = f.db.transaction(() =>
    f.db.updateTicket(f.ticket.id, {
      ticketTypeId: type.id,
      category: type.baseCategory,
      dispatchTeamId: f.otherTeam.id,
      dispatchReviewerId: f.reviewer.id,
      assignedTo: f.second.id,
      updatedAt: f.ticket.updated_at,
      updatedBy: f.manager.id,
    }),
  );
  assert.equal(changed.ticket_type_id, type.id);
  assert.equal(workflowFor(f.db, f.ticket.id).teamId, f.otherTeam.id);
  assert.equal(type.teamId, f.team.id);
  assert.ok(
    f.db
      .listTicketHistory(f.ticket.id)
      .some((x) => x.type === "category_changed"),
  );
});
test("Route overrides are update-only strict fields and cannot be injected into ticket creation", () => {
  assert.equal(
    ticketUpdate.safeParse({
      dispatchTeamId: null,
      dispatchReviewerId: crypto.randomUUID(),
      updatedAt: new Date().toISOString(),
    }).success,
    true,
  );
  assert.equal(
    ticketUpdate.safeParse({ dispatchTeamId: "wrong ID" }).success,
    false,
  );
  assert.equal(ticketCreate.safeParse({ dispatchTeamId: null }).success, false);
});

test("Dispatch can name the requesting tenant as reviewer for their own ticket", t => {
  const f = routingFixture();
  t.after(f.cleanup);
  const tenant = f.db.getTenantPortalUser(f.tenant.id);
  const options = ticket => ticketRoutingOptions(f.db, f.manager, ticket, workflowFor(f.db, ticket.id));
  assert.ok(!options(f.db.getById("tickets", f.ticket.id)).reviewers.some(r => r.id === tenant.id));
  const created = f.db.createTicket({
    unitId: f.unit.id, tenantId: f.tenant.id, leaseId: f.lease.id, createdBy: tenant.id,
    category: "other", priority: "medium", title: "Заменить лампу", description: "",
  });
  const ticket = f.db.getById("tickets", created.id);
  assert.ok(options(ticket).reviewers.some(r => r.id === tenant.id && r.isRequester));
  f.db.transaction(() => f.db.updateTicket(ticket.id, {
    updatedAt: ticket.updated_at, updatedBy: f.manager.id, dispatchReviewerId: tenant.id,
  }));
  const workflow = workflowFor(f.db, ticket.id);
  workflow.state = "awaiting_acceptance";
  assert.throws(() => decideTicket(f.db, f.manager, ticket.id, { action: "accept", updatedAt: workflow.updatedAt }), e => e.status === 403 || e.statusCode === 403);
  decideTicket(f.db, tenant, ticket.id, { action: "accept", updatedAt: workflow.updatedAt });
  assert.equal(workflow.acceptanceBy, tenant.id);
  assert.equal(workflow.state, "accepted");
});
