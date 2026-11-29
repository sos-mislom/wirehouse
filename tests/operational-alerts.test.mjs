import test from "node:test";
import assert from "node:assert/strict";
import { operationalAlertFacts } from "../apps/api/src/domain/operational-alerts.js";
import { clientDiagnosticInput } from "../packages/contracts/src/observability.ts";

test("Measured database, queue and mobile failure thresholds open and clear independent alerts", () => {
  const metrics = { requests: [{ statusClass: 5, count: 5 }, { statusClass: 2, count: 20 }], database: { ok: false, consecutiveFailures: 2 } };
  const state = { clients: [{ count: 5 }], queues: [{ kind: "exchange_outbox", pending: 2, failed: 1, oldest_seconds: 601 }, { kind: "notifications", pending: 1, failed: 0, oldest_seconds: 2 }] };
  const active = operationalAlertFacts(metrics, state).filter(item => item.active).map(item => item.key);
  assert.deepEqual(active, ["api.errors", "database.unavailable", "clients.errors", "queue.exchange_outbox.failed", "queue.exchange_outbox.age"]);
  metrics.database.ok = true; metrics.requests = [{ statusClass: 2, count: 25 }]; state.clients = []; state.queues.forEach(item => { item.pending = 0; item.failed = 0; item.oldest_seconds = 0; });
  assert.equal(operationalAlertFacts(metrics, state).filter(item => item.active).length, 0);
  state.integrations = [{ service: "one_c", unavailable: 1 }, { service: "push", unavailable: 0 }];
  assert.deepEqual(operationalAlertFacts(metrics, state).filter(item => item.active).map(item => item.key), ["integration.one_c.unavailable"]);
});

test("Client diagnostics cannot carry free-form messages, tokens, URLs, stacks or identifying payloads", () => {
  const body = { kind: "runtime", platform: "android", releaseVersion: "0.5.2" };
  assert.equal(clientDiagnosticInput.safeParse(body).success, true);
  for (const field of ["message", "stack", "token", "url", "userId", "deviceId", "phone"])
    assert.equal(clientDiagnosticInput.safeParse({ ...body, [field]: "private value" }).success, false);
  assert.equal(clientDiagnosticInput.safeParse({ ...body, kind: "arbitrary-unbounded-code" }).success, false);
  assert.equal(clientDiagnosticInput.safeParse({ ...body, releaseVersion: "https://private.example/token" }).success, false);
});
