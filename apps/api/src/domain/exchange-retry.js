export const exchangeAttemptLimit = 8;

// The first retry is due in one minute. Keep the final lease long enough
// for a late native ACK to arrive before reporting an uncertain delivery.
export function exchangeRetryAt(attempts, at = Date.now()) {
  const delaySeconds = Math.min(3600, 60 * 2 ** Math.min(6, Math.max(0, attempts - 1)));
  return new Date(at + delaySeconds * 1000).toISOString();
}

export function expireExchangeClaim(row, now) {
  if (row.attempts < exchangeAttemptLimit || !row.nextAttemptAt ||
      row.nextAttemptAt > now || row.status === "applied") return;
  if (row.status === "pending") {
    row.status = "failed";
    row.error = "ACCOUNTING_ACK_TIMEOUT";
    row.updatedAt = now;
  }
  row.nextAttemptAt = null;
}
