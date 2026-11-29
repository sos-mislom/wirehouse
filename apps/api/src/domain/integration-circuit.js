import { parseDto } from "../http/body.js";
import { circuitPolicyInput, integrationService } from "../../../../packages/contracts/src/integration-operations.ts";
import { integrationError, integrationSource } from "./integration-shared.js";

const fixedCodes = new Set(['REQUEST_TIMEOUT', 'NETWORK_ERROR', 'PROVIDER_4XX', 'PROVIDER_5XX', 'NATIVE_OPERATION_FAILED', 'STALE_HEARTBEAT', 'INTEGRATION_FAILURE']);
const clock = at => new Date(at).getTime();
const iso = value => new Date(value).toISOString();
function defaultCircuit(service, scopeKey, sourceId, at) {
  parseDto(integrationService, service);
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(scopeKey) || (service === 'one_c' ? sourceId !== scopeKey : sourceId !== null)) throw integrationError('INVALID_CIRCUIT_SCOPE');
  return { id: service + ':' + scopeKey, service, scopeKey, sourceId, state: 'closed', failureCount: 0, failureThreshold: 3, resetAfterMs: 60000, timeoutMs: service === 'one_c' ? 30000 : 10000, heartbeatTimeoutMs: 180000, version: 0,
    lastErrorCode: null, failureToken: null, openedAt: null, nextProbeAt: null, halfOpenAt: null, lastFailureAt: null, lastSuccessAt: null, updatedAt: at };
}
export function readIntegrationCircuit(db, service, scopeKey, sourceId = null, at = new Date().toISOString()) {
  const fallback = defaultCircuit(service, scopeKey, sourceId, at);
  if (sourceId) integrationSource(db, sourceId);
  return db.data.integration_circuits.find(row => row.id === fallback.id) ?? fallback;
}
function mutableCircuit(db, service, scopeKey, sourceId, at) {
  const value = readIntegrationCircuit(db, service, scopeKey, sourceId, at);
  if (!value.version) { value.version = 1; db.data.integration_circuits.push(value); }
  return value;
}
export function configureIntegrationCircuit(db, input, at = new Date().toISOString()) {
  const body = parseDto(circuitPolicyInput, input);
  return db.transaction(() => {
    const current = readIntegrationCircuit(db, body.service, body.scopeKey, body.sourceId, at);
    if (current.version !== body.version) throw integrationError('VERSION_CONFLICT', 'Настройки изменены. Обновите страницу');
    const row = mutableCircuit(db, body.service, body.scopeKey, body.sourceId, at);
    for (const key of ['failureThreshold', 'resetAfterMs', 'timeoutMs', 'heartbeatTimeoutMs']) row[key] = body[key];
    row.version++; row.updatedAt = at;
    return row;
  });
}
export function recordIntegrationFailure(db, service, scopeKey, { sourceId = null, code = 'INTEGRATION_FAILURE', token = null, at = new Date().toISOString() } = {}) {
  return db.transaction(() => {
    const row = mutableCircuit(db, service, scopeKey, sourceId, at);
    if (token && row.failureToken === token) return row;
    row.failureCount++; row.failureToken = token;
    row.lastFailureAt = at; row.lastErrorCode = fixedCodes.has(code) ? code : 'INTEGRATION_FAILURE';
    if (row.state === 'half_open' || row.failureCount >= row.failureThreshold) {
      row.state = 'open'; row.openedAt ??= at; row.nextProbeAt = iso(clock(at) + row.resetAfterMs); row.halfOpenAt = null;
    }
    row.version++; row.updatedAt = at; return row;
  });
}
export function recordIntegrationSuccess(db, service, scopeKey, { sourceId = null, at = new Date().toISOString() } = {}) {
  return db.transaction(() => {
    const row = mutableCircuit(db, service, scopeKey, sourceId, at);
    Object.assign(row, { state: 'closed', failureCount: 0, failureToken: null, lastErrorCode: null, openedAt: null, nextProbeAt: null, halfOpenAt: null, lastSuccessAt: at, updatedAt: at, version: row.version + 1 });
    return row;
  });
}
export function claimIntegrationProbe(db, service, scopeKey, { sourceId = null, at = new Date().toISOString() } = {}) {
  return db.transaction(() => {
    const current = readIntegrationCircuit(db, service, scopeKey, sourceId, at);
    if (current.state === 'closed') return { allowed: true, probe: false, circuit: current };
    if (current.state === 'open' && clock(at) < clock(current.nextProbeAt)) return { allowed: false, probe: false, circuit: current };
    // The provider deadline starts after the durable claim has travelled back
    // from PostgreSQL. Include bounded repository/transport overhead so short
    // policies cannot expire their lease before the first caller starts I/O.
    if (current.state === 'half_open' && clock(at) < clock(current.halfOpenAt) + current.timeoutMs + 5000) return { allowed: false, probe: false, circuit: current };
    const row = mutableCircuit(db, service, scopeKey, sourceId, at);
    row.state = 'half_open'; row.halfOpenAt = at; row.version++; row.updatedAt = at;
    return { allowed: true, probe: true, circuit: row };
  });
}
export async function callWithIntegrationCircuit(db, service, scopeKey, work, { sourceId = null, classifyOutcome = result => null, classifyError = error => fixedCodes.has(error?.code) ? error.code : 'NETWORK_ERROR' } = {}) {
  const claim = db.integrationCircuitClaim ? await db.integrationCircuitClaim(service, scopeKey, { sourceId }) : claimIntegrationProbe(db, service, scopeKey, { sourceId });
  if (!claim.allowed) throw integrationError('INTEGRATION_CIRCUIT_OPEN', 'Внешний сервис временно недоступен', 503);
  const controller = new AbortController(); let timer;
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(integrationError('REQUEST_TIMEOUT', 'Внешний сервис не ответил', 504)); }, claim.circuit.timeoutMs); });
    const result = await Promise.race([Promise.resolve().then(() => work(controller.signal)), timeout]);
    // The provider has answered. Durable SQL bookkeeping can outlast a short
    // provider deadline; it must not abort an already received response body.
    clearTimeout(timer);
    const failure = classifyOutcome(result);
    if (failure === 'skip') return result;
    if (failure) {
      if (db.integrationCircuitFailure) await db.integrationCircuitFailure(service, scopeKey, { sourceId, code: failure });
      else recordIntegrationFailure(db, service, scopeKey, { sourceId, code: failure });
    } else if (db.integrationCircuitSuccess) await db.integrationCircuitSuccess(service, scopeKey, { sourceId });
    else recordIntegrationSuccess(db, service, scopeKey, { sourceId });
    return result;
  } catch (error) {
    const code = classifyError(error);
    if (code === null) {
      // An answered business validation (e.g. an infected upload) proves the
      // provider is reachable; it does not trip its infrastructure breaker.
      if (db.integrationCircuitSuccess) await db.integrationCircuitSuccess(service,scopeKey,{sourceId});
      else recordIntegrationSuccess(db,service,scopeKey,{sourceId});
      throw error;
    }
    if (db.integrationCircuitFailure) await db.integrationCircuitFailure(service, scopeKey, { sourceId, code });
    else recordIntegrationFailure(db, service, scopeKey, { sourceId, code });
    // This wrapper never retries a possibly submitted external operation.
    throw Object.assign(integrationError(code, 'Не удалось получить ответ внешнего сервиса', code === 'REQUEST_TIMEOUT' ? 504 : 503), { outcomeUnknown: true });
  } finally { clearTimeout(timer); }
}
export async function checkNativeHeartbeat(db, source, at = new Date().toISOString()) {
  const row = db.integrationCircuitRead ? await db.integrationCircuitRead('one_c', source.id, source.id) : readIntegrationCircuit(db, 'one_c', source.id, source.id, at);
  const last = source.lastSeenAt ?? source.createdAt;
  if (!source.active || !last || clock(at) - clock(last) <= row.heartbeatTimeoutMs) return row;
  const window = Math.floor((clock(at) - clock(last)) / row.heartbeatTimeoutMs);
  const options = { sourceId: source.id, code: 'STALE_HEARTBEAT', token: 'heartbeat:' + last + ':' + window, at };
  return db.integrationCircuitFailure ? db.integrationCircuitFailure('one_c', source.id, options) : recordIntegrationFailure(db, 'one_c', source.id, options);
}
