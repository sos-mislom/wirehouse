import { z } from "zod";

export const integrationKind = z.enum(["properties", "units", "tenants", "leases", "meters", "accounts", "statements"]);
export const sourceDeletionFields = { deleted: z.boolean().optional() };
export const reconciliationInput = z.strictObject({
  schemaVersion: z.literal(1),
  runId: z.uuid(),
  capturedAt: z.iso.datetime({ offset: true }),
  completeKinds: z.array(integrationKind).min(1).max(7).refine(v => new Set(v).size === v.length, "Вид данных повторён"),
  items: z.array(z.strictObject({ kind: integrationKind, payload: z.unknown() })).max(5000),
});
export const bootstrapReportInput = z.strictObject({ runId: z.uuid() });
export const integrationService = z.enum(["one_c", "push", "telegram", "vk", "whatsapp", "smtp", "sms", "file_scanner"]);
export const circuitPolicyInput = z.strictObject({
  service: integrationService,
  scopeKey: z.string().trim().min(1).max(100),
  sourceId: z.uuid().nullable(),
  failureThreshold: z.number().int().min(1).max(20),
  resetAfterMs: z.number().int().min(1000).max(3600000),
  timeoutMs: z.number().int().min(100).max(120000),
  heartbeatTimeoutMs: z.number().int().min(1000).max(3600000).default(180000),
  version: z.number().int().nonnegative(),
}).refine(v => v.service === "one_c" ? v.sourceId === v.scopeKey : v.sourceId === null, "Подключение 1С требует точный источник");

export type ReconciliationInput = z.infer<typeof reconciliationInput>;
export type IntegrationService = z.infer<typeof integrationService>;
export type IntegrationCircuitPolicy = z.infer<typeof circuitPolicyInput>;
export type IntegrationDifference = {
  kind: z.infer<typeof integrationKind>;
  externalId: string;
  localId?: string;
  reason: "missing_in_site" | "missing_in_native" | "version_behind" | "version_ahead" | "snapshot_missing" | "snapshot_mismatch" | "canonical_missing";
  nativeVersion?: number;
  siteVersion?: number;
  fields?: string[];
};
export type IntegrationReport = {
  id: string; sourceId: string; kind: "reconciliation" | "bootstrap";
  runId: string; status: "ok" | "differences" | "failed";
  report: Record<string, unknown>; createdAt: string;
};
export type IntegrationCircuit = Omit<IntegrationCircuitPolicy, "version"> & {
  id: string; version: number; state: "closed" | "open" | "half_open";
  failureCount: number; lastErrorCode?: string | null; openedAt?: string | null;
  nextProbeAt?: string | null; halfOpenAt?: string | null; lastFailureAt?: string | null;
  lastSuccessAt?: string | null; updatedAt: string;
};
export const integrationOperationContracts = [
  { method: 'POST', path: /^\/api\/integrations\/accounting\/[a-zA-Z0-9-]+\/reconciliation$/, schema: reconciliationInput },
  { method: 'POST', path: /^\/api\/accounting\/sources\/[a-zA-Z0-9-]+\/bootstrap-check$/, schema: bootstrapReportInput },
  { method: 'PUT', path: /^\/api\/accounting\/circuits$/, schema: circuitPolicyInput },
];
