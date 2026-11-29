import crypto from "node:crypto";

export const integrationError = (code, message = "Не удалось выполнить обмен", status = 409) => Object.assign(new Error(message), { code, status });
export const canonicalIntegrationJson = value => JSON.stringify(sort(value));
function sort(value) {
  return Array.isArray(value) ? value.map(sort) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : value;
}
export const integrationHash = value => crypto.createHash('sha256').update(canonicalIntegrationJson(value)).digest('hex');
export function integrationSource(db, id) {
  const source = db.data.accounting_sources.find(row => row.id === id);
  if (!source) throw integrationError('NOT_FOUND', 'Подключение не найдено', 404);
  return source;
}
export function saveIntegrationReport(db, sourceId, kind, runId, input, report, createdBy = null, at = new Date().toISOString()) {
  integrationSource(db, sourceId);
  const payloadHash = integrationHash(input);
  const old = db.data.integration_reports.find(row => row.sourceId === sourceId && row.kind === kind && row.runId === runId);
  if (old) {
    if (old.payloadHash !== payloadHash) throw integrationError('REPORT_REPLAY_CONFLICT', 'ID сверки повторён с другим содержимым');
    return { item: old, duplicate: true };
  }
  const item = { id: crypto.randomUUID(), sourceId, kind, runId, status: report.issues.length ? 'differences' : 'ok', payloadHash, report, createdBy, createdAt: at };
  db.data.integration_reports.push(item);
  return { item, duplicate: false };
}
