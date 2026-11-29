import { table } from "./schema-table.js";

export const integrationTables = {
  integration_reports: table({
    text: "id sourceId kind runId status payloadHash createdBy",
    jsonb: "report",
    timestamptz: "createdAt",
  }, {
    required: ["sourceId", "kind", "runId", "status", "payloadHash", "report", "createdAt"],
    references: { sourceId: "accounting_sources", createdBy: "users" },
    checks: ["kind IN ('reconciliation','bootstrap')", "status IN ('ok','differences','failed')", "jsonb_typeof(report)='object'"],
  }),
  integration_circuits: table({
    text: "id service scopeKey sourceId state lastErrorCode failureToken",
    integer: "failureCount failureThreshold resetAfterMs timeoutMs heartbeatTimeoutMs version",
    timestamptz: "openedAt nextProbeAt halfOpenAt lastFailureAt lastSuccessAt updatedAt",
  }, {
    required: ["service", "scopeKey", "state", "failureCount", "failureThreshold", "resetAfterMs", "timeoutMs", "heartbeatTimeoutMs", "version", "updatedAt"],
    references: { sourceId: "accounting_sources" },
    checks: ["state IN ('closed','open','half_open')", "failure_count>=0", "failure_threshold BETWEEN 1 AND 20", "reset_after_ms BETWEEN 1000 AND 3600000", "timeout_ms BETWEEN 100 AND 120000", "heartbeat_timeout_ms BETWEEN 1000 AND 3600000", "version>0"],
  }),
};
