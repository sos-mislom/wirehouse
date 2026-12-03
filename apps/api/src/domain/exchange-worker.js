import { exchangeAttemptLimit, expireExchangeClaim } from "./exchange-retry.js";
import { processExchange } from "./accounting.js";
export function retryExchange(db, environment, at = new Date().toISOString()) {
  const activeSources = new Set(db.data.accounting_sources.filter(source => source.active && source.environment === environment).map(source => source.id));
  for (const row of db.data.exchange_outbox) {
    if (activeSources.has(row.sourceId)) expireExchangeClaim(row, at);
  }
  const due = db.data.exchange_inbox
    .filter(
      (r) =>
        r.status === "failed" &&
        r.attempts < exchangeAttemptLimit &&
        r.nextAttemptAt &&
        r.nextAttemptAt <= at &&
        activeSources.has(r.sourceId),
    )
    .slice(0, 20);
  for (const row of due)
    processExchange(db, row.sourceId, row.payload, environment);
  return due.length;
}
