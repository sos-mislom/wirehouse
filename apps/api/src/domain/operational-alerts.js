/** Thresholds describe measured service state; no user-supplied labels or text. */
export function operationalAlertFacts(metrics, state) {
  const requests = metrics.requests.reduce((sum, row) => sum + row.count, 0);
  const serverErrors = metrics.requests.filter(row => row.statusClass === 5).reduce((sum, row) => sum + row.count, 0);
  const facts = [
    { key: "api.errors", service: "api", severity: "critical", active: requests >= 10 && serverErrors >= 5 && serverErrors / requests >= 0.1, value: serverErrors, threshold: 5 },
    { key: "database.unavailable", service: "database", severity: "critical", active: metrics.database?.ok === false, value: metrics.database?.consecutiveFailures ?? 0, threshold: 1 },
    { key: "clients.errors", service: "clients", severity: "warning", active: state.clients.reduce((sum, item) => sum + item.count, 0) >= 5, value: state.clients.reduce((sum, item) => sum + item.count, 0), threshold: 5 },
  ];
  for (const queue of state.queues) {
    const service = queue.kind === "notifications" ? "notifications" : "exchange";
    facts.push({ key: `queue.${queue.kind}.failed`, service, severity: "warning", active: queue.failed > 0, value: queue.failed, threshold: 1 });
    facts.push({ key: `queue.${queue.kind}.age`, service, severity: "critical", active: queue.pending > 0 && queue.oldest_seconds >= 600, value: Math.max(0, queue.oldest_seconds), threshold: 600 });
  }
  for (const service of ["one_c", "telegram", "vk", "smtp", "sms", "push", "scanner"]) {
    const integration = state.integrations?.find(row => row.service === service);
    facts.push({ key: `integration.${service}.unavailable`, service: service === "one_c" ? "exchange" : service === "scanner" ? "api" : "notifications", severity: "critical", active: (integration?.unavailable ?? 0) > 0, value: integration?.unavailable ?? 0, threshold: 1 });
  }
  return facts;
}
