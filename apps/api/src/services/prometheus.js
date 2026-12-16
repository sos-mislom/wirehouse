import { timingSafeEqual } from "node:crypto";
import { readFile, statfs } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";

const queues = new Set(["exchange_inbox", "exchange_outbox", "notifications"]);
const services = new Set(["one_c", "telegram", "vk", "smtp", "sms", "push", "scanner"]);

// Requests are rolling totals (not cumulative counters). Never emit client-provided labels.
export function renderMetrics({ metrics, process, state, collectedAt }, disk, now = Date.now()) {
  const values = [];
  const gauge = (name, value, labels = "") => {
    if (Number.isFinite(value)) values.push(`bytrix_${name}${labels} ${value}`);
  };
  const rows = metrics.requests.filter(row => row.group !== "health");
  const sum = (field, entries = rows) => entries.reduce((acc, r) => acc + r[field], 0);
  const count = sum("count");
  gauge("uptime_seconds", metrics.uptimeSeconds);
  gauge("http_inflight", metrics.inFlight);
  gauge("http_requests_5m", count);
  gauge("http_errors_5m", sum("count", rows.filter(row => row.statusClass === 5)));
  gauge("http_4xx_5m", sum("count", rows.filter(row => row.statusClass === 4)));
  if (count) {
    gauge("http_mean_ms_5m", sum("durationSumMs") / count);
    gauge("http_max_ms_5m", Math.max(...rows.map(row => row.maxDurationMs)));
  }
  gauge("api_rss_bytes", process.rssBytes);
  gauge("api_heap_bytes", process.heapUsedBytes);
  gauge("event_loop_p99_ms", process.eventLoopDelayMs.p99);
  if (disk) {
    gauge("disk_free_bytes", disk.bavail * disk.bsize);
    gauge("disk_total_bytes", disk.blocks * disk.bsize);
  }
  const fresh = state && now - collectedAt < 150_000;
  gauge("collection_fresh", fresh ? 1 : 0);
  const db = metrics.database;
  if (db && now - Date.parse(db.checkedAt) < 150_000) {
    gauge("database_up", Number(db.ok));
    gauge("database_check_ms", db.durationMs);
  }
  if (fresh && db?.ok) {
    for (const key of ["total", "waiting", "idle"]) gauge(`pool_${key}`, state.pool?.[key]);
    gauge("client_errors_5m", sum("count", state.clients));
    for (const queue of state.queues) {
      if (!queues.has(queue.kind)) continue;
      const labels = `{queue="${queue.kind}"}`;
      gauge("queue_pending", queue.pending, labels);
      gauge("queue_failed", queue.failed, labels);
      gauge("queue_oldest_seconds", Math.max(0, queue.oldest_seconds), labels);
    }
    for (const row of state.integrations ?? []) {
      if (services.has(row.service)) gauge("integration_unavailable", row.unavailable, `{service="${row.service}"}`);
    }
  }
  return values.join("\n") + "\n";
}

export async function startMetricsServer({ monitor, tokenFile, port = 9464, host = "0.0.0.0" }) {
  if (!tokenFile) return;
  const token = (await readFile(tokenFile, "utf8")).trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid metrics token");
  const expected = Buffer.from(`Bearer ${token}`);
  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET" || req.url !== "/metrics") return res.writeHead(404).end();
    const actual = Buffer.from(req.headers.authorization ?? "");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      return res.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
    try {
      const disk = await statfs("/").catch(() => undefined);
      const body = renderMetrics(monitor.metricsSnapshot(), disk);
      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" }).end(body);
    } catch {
      res.writeHead(503).end();
    }
  });
  server.listen(port, host);
  await once(server, "listening");
  return { port: server.address().port, close: () => new Promise(resolve => server.close(resolve)) };
}
