import test from "node:test";
import assert from "node:assert/strict";
import { createOperationalMetrics, requestMetricGroup } from "../apps/api/src/services/operational-metrics.js";

test("Operational metrics bound untrusted labels and retain no route IDs, query values or people", () => {
  let now = Date.UTC(2026, 10, 29, 13);
  const metrics = createOperationalMetrics({ clock: () => now });
  const finish = metrics.beginRequest();
  assert.equal(metrics.snapshot().inFlight, 1);
  finish({ method: "POST", path: "/api/v1/tickets/private-id?phone=secret", status: 503, durationMs: 741 });
  finish({ method: "POST", path: "/api/auth/secret", status: 200, durationMs: 1 });
  for (let index = 0; index < 2000; index++) metrics.beginRequest()({ method: "custom-" + index, path: "/api/unknown-" + index, status: 1000 + index, durationMs: NaN });
  const result = metrics.snapshot();
  assert.equal(result.inFlight, 0); assert.equal(result.totalRequests, 2001);
  assert.equal(result.requests.length, 2);
  assert.equal(result.requests.find(row => row.group === "tickets").histogram[4], 1);
  for (const value of ["private-id", "secret", "phone", "custom-1", "unknown-1"]) assert.equal(JSON.stringify(result).includes(value), false);
  assert.equal(requestMetricGroup("/api/v1/documents/id/file"), "documents");
  now += 61 * 60000;
  assert.equal(metrics.snapshot().requests.length, 0);
  assert.equal(metrics.snapshot().totalRequests, 2001);
});

test("Actual database probe failures are distinguishable from a healthy probe and its recovery", () => {
  const metrics = createOperationalMetrics({ clock: () => 100000 });
  assert.equal(metrics.snapshot().database, null);
  metrics.databaseProbe({ ok: false, durationMs: 5000 });
  metrics.databaseProbe({ ok: false, durationMs: 5010 });
  assert.equal(metrics.snapshot().database.consecutiveFailures, 2);
  metrics.databaseProbe({ ok: true, durationMs: 8.4 });
  assert.equal(metrics.snapshot().database.ok, true);
  assert.equal(metrics.snapshot().database.durationMs, 8);
  assert.equal(metrics.snapshot().database.consecutiveFailures, 0);
});
