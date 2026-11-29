import { versionedApiPath } from "../../../../packages/contracts/src/api-version.ts";

export type ErrorCorrelation = { requestId?: string; traceId?: string };
const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const trace = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f0-9]{32}$/.test(value) &&
  value !== "0".repeat(32);
export const newRequestTrace = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
export function errorCorrelation(
  response: Pick<Response, "headers">,
  payload?: unknown,
): ErrorCorrelation {
  const body =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const headerRequest = response.headers?.get?.("X-Request-ID"),
    headerTrace = response.headers?.get?.("X-Trace-ID");
  return {
    ...(uuid(headerRequest)
      ? { requestId: headerRequest }
      : uuid(body.requestId)
        ? { requestId: body.requestId }
        : {}),
    ...(trace(headerTrace)
      ? { traceId: headerTrace }
      : trace(body.traceId)
        ? { traceId: body.traceId }
        : {}),
  };
}
// Existing installed clients keep their legacy paths. A new deployment can
// select v1 without changing internal query keys, offline intents or documents.
export function wireApiPath(path: string) {
  return import.meta.env?.VITE_WAREHOUSE_API_VERSION === "v1"
    ? versionedApiPath(path)
    : path;
}
