import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOperationalMonitor } from "../apps/api/src/services/operational-monitor.js";
import { createOperationalMetrics } from "../apps/api/src/services/operational-metrics.js";
import { startMetricsServer, renderMetrics } from "../apps/api/src/services/prometheus.js";

test("metrics are opt-in, authenticated, aggregate only and reuse operational collection", async t => {
  const temp = await mkdtemp(join(tmpdir(), "bytrix-metrics-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tokenFile = join(temp, "token");
  const token = randomBytes(32).toString("hex");
  let reads = 0;
  const metrics = createOperationalMetrics();
  const monitor = createOperationalMonitor({ metrics, db: {
    health: async () => {},
    operationalScope: (_, work) => work(),
    operationalSyncIncidents: () => [],
    operationalState() {
      reads++;
      return {
        pool: { total: 3, idle: 2, waiting: 0 },
        queues: [{ kind: "exchange_outbox", pending: 2, failed: 1, oldest_seconds: 45 }],
        clients: [{ platform: "private-name", count: 3 }],
        integrations: [{ service: "private-name", unavailable: 1 }, { service: "one_c", unavailable: 0 }],
      };
    },
  } });
  t.after(() => monitor.close());
  assert.equal(await startMetricsServer({ monitor }), undefined);
  const options = { monitor, tokenFile, port: 0, host: "127.0.0.1" };
  await writeFile(tokenFile, "bad");
  await assert.rejects(startMetricsServer(options), /Invalid metrics token/);
  await writeFile(tokenFile, token + "\n");
  const server = await startMetricsServer(options);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.port}/metrics`;
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { authorization: `Bearer ${"0".repeat(64)}` } })).status, 401);
  assert.equal((await fetch(url + "?query", { headers })).status, 404);
  assert.equal((await fetch(url, { headers, method: "POST" })).status, 404);
  assert.equal((await monitor.cycle()).ok, true);
  metrics.beginRequest()({ path: "/api/tickets/private-name", method: "GET", status: 500, durationMs: 88 });
  metrics.beginRequest()({ path: "/health", method: "GET", status: 200, durationMs: 10 });
  for (let i = 0; i < 2; i++) {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.match(text, /bytrix_http_errors_5m 1\n/);
    assert.match(text, /bytrix_http_mean_ms_5m 88\n/);
    assert.match(text, /bytrix_queue_pending\{queue="exchange_outbox"\} 2\n/);
    assert.doesNotMatch(text, /private-name|NaN|undefined/);
    assert.equal(text.includes(token), false);
  }
  assert.equal(reads, 1);
  const stale = renderMetrics(monitor.metricsSnapshot(), null, Date.now() + 180000);
  assert.match(stale, /bytrix_collection_fresh 0/);
  assert.doesNotMatch(stale, /queue_pending|database_up/);
});
