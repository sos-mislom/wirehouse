import { decodeRow } from "./schema.js";
import {
  readIntegrationCircuit, configureIntegrationCircuit, claimIntegrationProbe,
  recordIntegrationSuccess, recordIntegrationFailure,
} from "../domain/integration-circuit.js";

// Provider I/O can finish after its enclosing business transaction rolls back.
// This repository owns short independent row transactions, never that business
// snapshot or the global domain-write lock. Policy and runtime use one reducer.
export function createIntegrationCircuitsRepository(pool) {
  const columns = ["id", "service", "scope_key", "source_id", "state", "last_error_code", "failure_token", "failure_count", "failure_threshold", "reset_after_ms", "timeout_ms", "heartbeat_timeout_ms", "version", "opened_at", "next_probe_at", "half_open_at", "last_failure_at", "last_success_at", "updated_at"];
  const properties = ["id", "service", "scopeKey", "sourceId", "state", "lastErrorCode", "failureToken", "failureCount", "failureThreshold", "resetAfterMs", "timeoutMs", "heartbeatTimeoutMs", "version", "openedAt", "nextProbeAt", "halfOpenAt", "lastFailureAt", "lastSuccessAt", "updatedAt"];
  async function model(client, service, scopeKey, sourceId, { lock = false } = {}) {
    let sources = [];
    if (sourceId) {
      const result = await client.query("SELECT id FROM warehouse.accounting_sources WHERE id=$1", [sourceId]);
      sources = result.rows;
    }
    const { rows } = await client.query("SELECT * FROM warehouse.integration_circuits WHERE service=$1 AND scope_key=$2" + (lock ? " FOR UPDATE" : ""), [service, scopeKey]);
    return { data: { accounting_sources: sources, integration_circuits: rows.map(row => decodeRow("integration_circuits", row)) }, transaction: work => work() };
  }
  async function mutate(service, scopeKey, sourceId, work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '10s'");
      // Covers an absent row as well as updates; unrelated providers/sources
      // do not wait for one another.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["integration:" + service + ":" + scopeKey]);
      const db = await model(client, service, scopeKey, sourceId, { lock: true });
      const previousVersion = db.data.integration_circuits[0]?.version;
      const result = work(db);
      const row = db.data.integration_circuits[0];
      if (row && row.version !== previousVersion) {
        await client.query(`INSERT INTO warehouse.integration_circuits(${columns.join(",")}) VALUES(${columns.map((_, index) => "$" + (index + 1)).join(",")})
          ON CONFLICT(id) DO UPDATE SET ${columns.slice(1).map(name => `${name}=EXCLUDED.${name}`).join(",")}`, properties.map(name => row[name] ?? null));
        const { rows } = await client.query("UPDATE warehouse.realtime_state SET revision=revision+1 WHERE id RETURNING epoch::text, revision::text");
        if(rows[0])await client.query("SELECT pg_notify('wirehouse_changes',$1)",[JSON.stringify({type:'invalidate',cursor:rows[0],resources:['accounting']})]);
      }
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {}); throw error;
    } finally { client.release(); }
  }
  const repository = {
    async integrationCircuitRead(service, scopeKey, sourceId = null) {
      return readIntegrationCircuit(await model(pool, service, scopeKey, sourceId), service, scopeKey, sourceId);
    },
    async integrationCircuitList(sourceId = null) {
      // External providers are global. Keep their existing policy visible
      // while narrowing only 1C circuits to the selected accounting source.
      const { rows } = await pool.query("SELECT * FROM warehouse.integration_circuits WHERE ($1::text IS NULL OR source_id IS NULL OR source_id=$1) ORDER BY service,scope_key", [sourceId]);
      return rows.map(row => decodeRow("integration_circuits", row));
    },
    async integrationCircuitClaim(service, scopeKey, options = {}) {
      return mutate(service, scopeKey, options.sourceId ?? null, db => claimIntegrationProbe(db, service, scopeKey, options));
    },
    async integrationCircuitSuccess(service, scopeKey, options = {}) {
      return mutate(service, scopeKey, options.sourceId ?? null, db => recordIntegrationSuccess(db, service, scopeKey, options));
    },
    async integrationCircuitFailure(service, scopeKey, options = {}) {
      return mutate(service, scopeKey, options.sourceId ?? null, db => recordIntegrationFailure(db, service, scopeKey, options));
    },
    async integrationCircuitConfigure(input) {
      return mutate(input.service, input.scopeKey, input.sourceId, db => configureIntegrationCircuit(db, input));
    },
    async integrationCircuitCheckHeartbeats(at = new Date().toISOString()) {
      const {rows}=await pool.query("SELECT id,created_at,last_seen_at FROM warehouse.accounting_sources WHERE active ORDER BY id");
      let stale=0;
      for(const source of rows){
        const circuit=await repository.integrationCircuitRead('one_c',source.id,source.id);
        const last=source.last_seen_at??source.created_at;
        if(!last||new Date(at).getTime()-new Date(last).getTime()<=circuit.heartbeatTimeoutMs)continue;
        const window=Math.floor((new Date(at).getTime()-new Date(last).getTime())/circuit.heartbeatTimeoutMs);
        await repository.integrationCircuitFailure('one_c',source.id,{sourceId:source.id,code:'STALE_HEARTBEAT',token:'heartbeat:'+last+':'+window,at});
        stale++;
      }
      return {checked:rows.length,stale};
    },
  };
  return repository;
}
