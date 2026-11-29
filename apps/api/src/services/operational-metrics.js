const GROUPS = new Set(["auth", "tickets", "readings", "accounting", "integrations", "documents", "operations", "registry", "system", "diagnostics"]);
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]);
const BOUNDS = [50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000];

export function requestMetricGroup(value) {
  const path = String(value ?? "").split("?", 1)[0].replace(/^\/api\/v1\//, "/api/");
  const group = path.match(/^\/api\/([a-z-]+)(?:\/|$)/)?.[1];
  if (GROUPS.has(group)) return group;
  if (path === "/health") return "health";
  return "other";
}

/** Bounded labels only: no URLs, request bodies, people, devices or user IDs. */
export function createOperationalMetrics({ clock = Date.now } = {}) {
  const startedAt = clock();
  const windows = new Map();
  let inFlight = 0, totalRequests = 0, databaseFailures = 0;
  let lastDatabase = null;
  const trim = () => {
    const earliest = Math.floor(clock() / 60000) - 59;
    for (const minute of windows.keys()) if (minute < earliest) windows.delete(minute);
  };
  const bucket = () => {
    trim();
    const minute = Math.floor(clock() / 60000);
    if (!windows.has(minute)) windows.set(minute, new Map());
    return windows.get(minute);
  };
  return {
    beginRequest() {
      inFlight++;
      let finished = false;
      return (event) => {
        if (finished) return;
        finished = true; inFlight = Math.max(0, inFlight - 1);
        const method = METHODS.has(event.method) ? event.method : "OTHER";
        const group = requestMetricGroup(event.path);
        const status = Number.isInteger(event.status) && event.status >= 100 && event.status < 600 ? Math.floor(event.status / 100) : 0;
        const durationMs = Number.isFinite(event.durationMs) && event.durationMs >= 0 ? Math.min(event.durationMs, 3600000) : 0;
        const rows = bucket(), key = `${group}:${method}:${status}`;
        const row = rows.get(key) ?? { group, method, statusClass: status, count: 0, durationSumMs: 0, maxDurationMs: 0, histogram: Array(BOUNDS.length + 1).fill(0) };
        row.count++; row.durationSumMs += durationMs; row.maxDurationMs = Math.max(row.maxDurationMs, durationMs);
        const index = BOUNDS.findIndex(bound => durationMs <= bound);
        row.histogram[index === -1 ? BOUNDS.length : index]++;
        rows.set(key, row); totalRequests++;
      };
    },
    databaseProbe({ ok, durationMs }) {
      databaseFailures = ok ? 0 : databaseFailures + 1;
      lastDatabase = { ok: Boolean(ok), durationMs: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : null, checkedAt: new Date(clock()).toISOString(), consecutiveFailures: databaseFailures };
    },
    snapshot(minutes = 5) {
      trim();
      const count = Math.min(60, Math.max(1, Math.floor(minutes))), merged = new Map();
      const earliest = Math.floor(clock() / 60000) - count + 1;
      for (const [minute, rows] of windows) if (minute >= earliest) for (const [key, row] of rows) {
        const aggregate = merged.get(key) ?? { ...row, count: 0, durationSumMs: 0, maxDurationMs: 0, histogram: Array(BOUNDS.length + 1).fill(0) };
        aggregate.count += row.count; aggregate.durationSumMs += row.durationSumMs; aggregate.maxDurationMs = Math.max(aggregate.maxDurationMs, row.maxDurationMs);
        row.histogram.forEach((value, index) => { aggregate.histogram[index] += value; });
        merged.set(key, aggregate);
      }
      const requests = [...merged.values()].sort((a, b) => `${a.group}:${a.method}:${a.statusClass}`.localeCompare(`${b.group}:${b.method}:${b.statusClass}`));
      return { startedAt: new Date(startedAt).toISOString(), capturedAt: new Date(clock()).toISOString(), uptimeSeconds: Math.floor((clock() - startedAt) / 1000), windowMinutes: count, inFlight, totalRequests, histogramUpperBoundsMs: [...BOUNDS, null], requests, database: lastDatabase ? { ...lastDatabase } : null };
    },
  };
}

export const operationalMetrics = createOperationalMetrics();
