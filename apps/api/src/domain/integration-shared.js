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
// Human-readable presentation is derived for the administrator response. The
// immutable report, native IDs, compared fields and original hashes stay intact.
export function integrationIssueLabel(db, sourceId, issue) {
  const kind = issue.kind === 'accounts' ? 'personal_accounts' : issue.kind;
  const link = (db.data.external_links ?? []).find(row => row.sourceId === sourceId && row.entityType === kind && row.externalId === issue.externalId);
  const localId = issue.localId ?? link?.localId;
  if (kind === 'statements') {
    const statement = (db.data.account_statements ?? []).find(row => row.sourceId === sourceId && row.externalId === issue.externalId);
    const account = statement && (db.data.personal_accounts ?? []).find(row => row.id === statement.accountId && row.sourceId === sourceId);
    if (account) return `${account.number} · ${statement.period}`;
  }
  if (kind && localId) {
    const row = (db.data[kind] ?? []).find(item => item.id === localId);
    const value = row && (row.name ?? row.number ?? row.contract_number);
    if (value) return String(value).slice(0, 600);
  }
  const tenantIds = issue.tenantIds ?? (issue.tenantId ? [issue.tenantId] : []);
  const tenantNames = [...new Set(tenantIds.map(id => (db.data.tenants ?? []).find(row => row.id === id)?.name).filter(Boolean))];
  if (tenantNames.length) return tenantNames.join(' · ').slice(0, 600);
  if (issue.userId) {
    const user = (db.data.users ?? []).find(row => row.id === issue.userId);
    if (user?.full_name) return String(user.full_name).slice(0, 600);
  }
  const native = link?.sourceSnapshot;
  return String(native?.name ?? native?.number ?? native?.contractNumber ?? '').slice(0, 600);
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
