import { parseDto } from "../http/body.js";
import { reconciliationInput } from "../../../../packages/contracts/src/integration-operations.ts";
import { propertyExchangeInput, unitExchangeInput, tenantExchangeInput, leaseExchangeInput, meterExchangeInput, accountExchangeInput, statementInput } from "../../../../packages/contracts/src/accounting.ts";
import { canonicalIntegrationJson, integrationError, integrationHash, integrationSource, saveIntegrationReport } from "./integration-shared.js";

const schemas = { properties: propertyExchangeInput, units: unitExchangeInput, tenants: tenantExchangeInput, leases: leaseExchangeInput, meters: meterExchangeInput, accounts: accountExchangeInput, statements: statementInput };
const entityKind = kind => kind === 'accounts' ? 'personal_accounts' : kind;
const semantic = value => Object.fromEntries(Object.entries(value).filter(([key]) => !['version', 'asOf'].includes(key)));
export const RECONCILIATION_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function reconciliationDue(db, sourceId, at = new Date().toISOString()) {
  const snapshots = db.data.integration_reports.filter(row => row.sourceId === sourceId && row.kind === 'reconciliation').map(row => row.report.capturedAt);
  const latest = snapshots.sort().at(-1);
  return !latest || new Date(at).getTime() - new Date(latest).getTime() >= RECONCILIATION_INTERVAL_MS;
}
function storedAccount(db, sourceId, externalId) {
  const account = db.data.personal_accounts.find(row => row.sourceId === sourceId && row.externalId === externalId);
  if (!account) return null;
  const lease = db.data.external_links.find(link => link.sourceId === sourceId && link.entityType === 'leases' && link.localId === account.leaseId);
  if (!lease) return null;
  return { externalId, leaseExternalId: lease.externalId, number: account.number, validFrom: account.validFrom, validTo: account.validTo, status: account.status };
}
function storedStatement(db, sourceId, externalId) {
  const value = db.data.account_statements.find(row => row.sourceId === sourceId && row.externalId === externalId);
  if (!value) return null;
  const account = db.data.personal_accounts.find(row => row.id === value.accountId && row.sourceId === sourceId);
  return account ? { externalId, accountExternalId: account.externalId, period: value.period, opening: value.opening, charged: value.charged, paid: value.paid, closing: value.closing, lines: value.lines } : null;
}
export function reconcileAccountingSource(db, sourceId, input, { actorId = null, at = new Date().toISOString() } = {}) {
  const body = parseDto(reconciliationInput, input); integrationSource(db, sourceId);
  if (new Date(body.capturedAt).getTime() > new Date(at).getTime() + 300000) throw integrationError('SOURCE_CLOCK_SKEW', 'Время снимка опережает сервер');
  const kinds = new Set(body.completeKinds), seen = new Set();
  const items = body.items.map(item => {
    if (!kinds.has(item.kind)) throw integrationError('INCOMPLETE_RECONCILIATION_SCOPE', 'Вид данных не объявлен полным');
    const payload = parseDto(schemas[item.kind], item.payload), key = item.kind + ':' + payload.externalId;
    if (seen.has(key)) throw integrationError('DUPLICATE_EXTERNAL_ID', 'В снимке повторён внешний ID');
    seen.add(key); return { kind: item.kind, payload };
  });
  return db.transaction(() => {
    const old = db.data.integration_reports.find(row => row.sourceId === sourceId && row.kind === 'reconciliation' && row.runId === body.runId);
    if (old) {
      if (old.payloadHash !== integrationHash(body)) throw integrationError('REPORT_REPLAY_CONFLICT', 'ID сверки повторён с другим содержимым');
      return { item: old, duplicate: true };
    }
    const issues = [];
    for (const { kind, payload } of items) {
      const link = db.data.external_links.find(row => row.sourceId === sourceId && row.entityType === entityKind(kind) && row.externalId === payload.externalId);
      const statement = kind === 'statements' ? db.data.account_statements.find(row => row.sourceId === sourceId && row.externalId === payload.externalId) : null;
      const stored = kind === 'accounts' ? storedAccount(db, sourceId, payload.externalId) : kind === 'statements' ? storedStatement(db, sourceId, payload.externalId) : link?.sourceSnapshot;
      const base = { kind, externalId: payload.externalId, ...(link ? { localId: link.localId } : {}), nativeVersion: payload.version };
      if (!link && !statement) { issues.push({ ...base, reason: 'missing_in_site' }); continue; }
      const version = statement?.version ?? link.version;
      if (version !== payload.version) issues.push({ ...base, siteVersion: version, reason: version < payload.version ? 'version_behind' : 'version_ahead' });
      if (link && !db.data[entityKind(kind)].some(row => row.id === link.localId)) { issues.push({ ...base, reason: 'canonical_missing' }); continue; }
      if (!stored) { issues.push({ ...base, reason: 'snapshot_missing' }); continue; }
      const actual = semantic(stored), expected = semantic(payload);
      if (canonicalIntegrationJson(actual) !== canonicalIntegrationJson(expected)) {
        const fields = [...new Set([...Object.keys(actual), ...Object.keys(expected)])].filter(key => canonicalIntegrationJson(actual[key]) !== canonicalIntegrationJson(expected[key])).sort();
        issues.push({ ...base, siteVersion: version, reason: 'snapshot_mismatch', fields });
      }
    }
    for (const link of db.data.external_links.filter(row => row.sourceId === sourceId)) {
      const kind = link.entityType === 'personal_accounts' ? 'accounts' : link.entityType;
      if (kinds.has(kind) && !seen.has(kind + ':' + link.externalId)) issues.push({ kind, externalId: link.externalId, localId: link.localId, siteVersion: link.version, reason: 'missing_in_native' });
    }
    for (const statement of db.data.account_statements.filter(row => row.sourceId === sourceId)) {
      if (kinds.has('statements') && !seen.has('statements:' + statement.externalId)) issues.push({ kind: 'statements', externalId: statement.externalId, localId: statement.id, siteVersion: statement.version, reason: 'missing_in_native' });
    }
    // Detection never repairs authority, deletes canonical rows, rewrites source
    // versions or treats omission as a tombstone. Explicit lifecycle is separate.
    return saveIntegrationReport(db, sourceId, 'reconciliation', body.runId, body, { schemaVersion: 1, capturedAt: body.capturedAt, completeKinds: body.completeKinds, compared: items.length, issues }, actorId, at);
  });
}
