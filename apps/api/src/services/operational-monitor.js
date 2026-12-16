import { monitorEventLoopDelay } from "node:perf_hooks";
import { operationalMetrics } from "./operational-metrics.js";
import { operationalAlertFacts } from "../domain/operational-alerts.js";

export function createOperationalMonitor({ db, metrics = operationalMetrics, logger = value => console.info(JSON.stringify(value)) }) {
  const eventLoop = monitorEventLoopDelay({ resolution: 20 });
  eventLoop.enable();
  let running;
  let latest;
  let unpersistedDatabaseFailures = 0;
  const processState = () => {
    const memory = process.memoryUsage();
    const ms = value => Number.isFinite(value) ? Math.max(0, Math.round(value / 1e6)) : 0;
    return { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal, eventLoopDelayMs: { mean: ms(eventLoop.mean), max: ms(eventLoop.max), p99: ms(eventLoop.percentile(99)) } };
  };
  return {
    // Reuse the background collection. A scrape must never start SQL queries.
    metricsSnapshot() {
      return { ...latest, metrics: metrics.snapshot(), process: processState() };
    },
    async snapshot() {
      return { ...await db.operationalState(), metrics: metrics.snapshot(), process: processState() };
    },
    cycle() {
      if (running) return running;
      running = (async () => {
        const started = performance.now();
        try {
          await db.health();
          metrics.databaseProbe({ ok: true, durationMs: performance.now() - started });
        } catch {
          unpersistedDatabaseFailures++;
          metrics.databaseProbe({ ok: false, durationMs: performance.now() - started });
          logger({ event: "operational_alert", key: "database.unavailable", service: "database", severity: "critical", state: "open" });
          return { ok: false, code: "DATABASE_UNAVAILABLE" };
        }
        await db.integrationCircuitCheckHeartbeats?.();
        let sample;
        const transitions = await db.operationalScope({}, async () => {
          const state = await db.operationalState();
          sample = { queues: state.queues, clients: state.clients, pool: state.pool, integrations: state.integrations };
          const outage = unpersistedDatabaseFailures ? await db.operationalSyncIncidents([{ key: "database.unavailable", service: "database", severity: "critical", active: true, value: unpersistedDatabaseFailures, threshold: 1 }]) : [];
          return [...outage, ...await db.operationalSyncIncidents(operationalAlertFacts(metrics.snapshot(), state))];
        });
        latest = { state: sample, collectedAt: Date.now() };
        unpersistedDatabaseFailures = 0;
        for (const transition of transitions) logger({ event: "operational_alert", ...transition });
        return { ok: true };
      })().catch(() => {
        logger({ event: "operational_collection_failed", code: "OPERATIONAL_STATE_UNAVAILABLE" });
        return { ok: false, code: "OPERATIONAL_STATE_UNAVAILABLE" };
      }).finally(() => { running = undefined; });
      return running;
    },
    async close() {
      await running;
      eventLoop.disable();
    },
  };
}
