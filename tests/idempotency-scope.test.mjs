import test from "node:test";
import assert from "node:assert/strict";
import {
  idempotencyFor,
  idempotencyKeyFor,
  authorizeIdempotentReplay,
} from "../apps/api/src/http/idempotency.js";
import { Readable } from "node:stream";
import { preloadBody } from "../apps/api/src/http/body.js";
import { fixture } from "./fixtures.mjs";

const key = "scope-test-key-0000001";
const request = (authorization = "Bearer test-session", value = key) => ({
  headers: { authorization, "idempotency-key": value },
});
const url = (path) => new URL(path, "https://test.invalid");

test("Only guarded mobile queue commands can read or create cached receipts", () => {
  for (const [method, path] of [
    ["POST", "/api/tickets"],
    ["POST", "/api/tickets/test-ticket/comments"],
    ["POST", "/api/tickets/test-ticket/attachments"],
    ["PUT", "/api/tickets/test-ticket/checklist/test-item"],
    ["POST", "/api/tickets/test-ticket/workflow/decision"],
    ["POST", "/api/documents"],
    ["PUT", "/api/tickets/test-ticket"],
    ["POST", "/api/tickets/test-ticket/workflow/terms"],
    ["POST", "/api/readings/submissions/test-reading/review"],
    ["PUT", "/api/readings/submissions/test-reading/photo"],
    ["POST", "/api/operations/equipment"],
    ["PUT", "/api/operations/meters/test-meter"],
  ]) {
    assert.equal(
      idempotencyKeyFor(request(), method, url(path)),
      key,
      `${method} ${path}`,
    );
  }

  // These commands require their full ordinary route authorization each time.
  // A stale response must not conceal a revoked lease/property context, and
  // authentication responses must never be stored in the command cache.
  for (const [method, path] of [
    ["POST", "/api/auth/staff/login"],
    ["POST", "/api/auth/tenant/request-otp"],
    ["POST", "/api/integrations/accounting/source/messages"],
    ["PUT", "/api/leases/test-lease"],
    ["POST", "/api/leases/test-lease/documents"],
    ["PUT", "/api/documents/test-document"],
    ["DELETE", "/api/documents/test-document"],
    ["POST", "/api/billing/invoices/test-invoice/payments"],
    ["POST", "/api/push/devices"],
    ["GET", "/api/tickets/test-ticket/comments"],
    ["HEAD", "/api/documents"],
  ]) {
    assert.equal(
      idempotencyKeyFor(request(), method, url(path)),
      null,
      `${method} ${path}`,
    );
    assert.equal(
      idempotencyKeyFor(request("", "invalid"), method, url(path)),
      null,
    );
  }
  assert.throws(
    () =>
      idempotencyKeyFor(request("", "short"), "POST", url("/api/documents")),
    { status: 400, code: "INVALID_IDEMPOTENCY_KEY" },
  );
});

test("Receipt ownership uses the authenticated user identity across renewed sessions", () => {
  const first = idempotencyFor(
    request("Bearer old-session"),
    "POST",
    url("/api/documents"),
    "user-a",
  );
  const renewed = idempotencyFor(
    request("Bearer renewed-session"),
    "POST",
    url("/api/documents"),
    "user-a",
  );
  const other = idempotencyFor(
    request("Bearer other-session"),
    "POST",
    url("/api/documents"),
    "user-b",
  );
  assert.equal(first.scope, renewed.scope);
  assert.notEqual(first.scope, other.scope);
  assert.throws(
    () => idempotencyFor(request(), "POST", url("/api/documents")),
    { status: 401, code: "UNAUTHORIZED" },
  );
});

test("Cached payment confirmations recheck billing permission after a staff access change", async () => {
  const f = fixture();
  try {
    const t = f.db.createTicket({
      unitId: f.unit.id,
      tenantId: f.tenant.id,
      leaseId: f.lease.id,
      createdBy: f.admin.id,
      assignedTo: f.worker.id,
      category: "other",
      priority: "medium",
      title: "Оплата",
      description: "Проверка",
    });
    const body = Buffer.from(JSON.stringify({ action: "confirm_payment" }));
    const req = Readable.from([body]);
    req.headers = { "content-length": String(body.length) };
    req.method = "POST";
    await preloadBody(req);
    const path = url(`/api/tickets/${t.id}/workflow/decision`);
    const response = JSON.stringify({ item: { amount: 100, accountId: null } });
    assert.doesNotThrow(() =>
      authorizeIdempotentReplay(f.db, f.manager, req, path, response),
    );
    const readonly = {
      ...f.manager,
      permissions: ["workspace.read", "finance.read", "tickets.write"],
    };
    assert.throws(
      () => authorizeIdempotentReplay(f.db, readonly, req, path, response),
      (error) => error.status === 403,
    );
  } finally {
    f.cleanup();
  }
});
