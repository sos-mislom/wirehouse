import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { resolveHttpApiPath } from "../../../../packages/contracts/src/api-version.ts";
import { operationalMetrics } from "../services/operational-metrics.js";

const context = new AsyncLocalStorage();
const requests = new WeakMap();
export const validTraceId = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{32}$/.test(value) &&
  value !== "0".repeat(32);
export const currentRequestTrace = () => context.getStore();
export function traceForRequest(request, traceId) {
  let trace = requests.get(request);
  if (!trace) {
    trace = Object.freeze({
      requestId: crypto.randomUUID(),
      traceId: validTraceId(traceId)
        ? traceId
        : validTraceId(request.headers?.["x-trace-id"])
          ? request.headers["x-trace-id"]
          : crypto.randomBytes(16).toString("hex"),
    });
    requests.set(request, trace);
  }
  return trace;
}
export function canonicalizeApiUrl(request, url) {
  const selected = resolveHttpApiPath(url.pathname);
  if (!selected.supported)
    throw Object.assign(new Error("Версия API не поддерживается"), {
      status: 404,
      code: "API_VERSION_UNSUPPORTED",
    });
  if (selected.entry === "v1") {
    url.pathname = selected.canonicalPath;
    // DTO parsing and command receipts see the exact same canonical path for
    // both entry points. Query and raw body bytes are never rewritten.
    request.url = url.pathname + url.search;
  }
  return selected;
}
export function safeTraceCode(value, fallback = "REQUEST_ERROR") {
  return typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value)
    ? value
    : fallback;
}
export function errorEnvelope(value, trace) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const omitDiagnostics = (item) => {
    if (Array.isArray(item)) return item.map(omitDiagnostics);
    if (item === null || typeof item !== "object") return item;
    return Object.fromEntries(Object.entries(item)
      .filter(([name]) => !["stack", "stackTrace", "cause", "debug"].includes(name))
      .map(([name, child]) => [name, omitDiagnostics(child)]));
  };
  const result = {
    ...omitDiagnostics(value),
    requestId: trace.requestId,
    traceId: trace.traceId,
  };
  if (
    typeof result.error === "string" &&
    /(?:\r?\n\s*at\s|\b(?:Error|Exception):[^\n]*\n)/.test(result.error)
  )
    result.error =
      "Не удалось выполнить запрос. Передайте код обращения ответственному.";
  return result;
}
const exposed = "X-Request-ID, X-Trace-ID, API-Version";
function expose(value) {
  return [
    ...new Set(
      [...String(value ?? "").split(","), ...exposed.split(",")]
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ].join(", ");
}
export function traceResponse(response, trace) {
  const fixed = {
    "x-request-id": trace.requestId,
    "x-trace-id": trace.traceId,
    "api-version": "1",
  };
  for (const [name, value] of Object.entries(fixed))
    response.setHeader(name, value);
  response.setHeader("Access-Control-Expose-Headers", exposed);
  const header = (name, value) =>
    fixed[name.toLowerCase()] ??
    (name.toLowerCase() === "access-control-expose-headers"
      ? expose(value)
      : value);
  let proxy;
  proxy = new Proxy(response, {
    get(target, name) {
      if (name === "setHeader")
        return (key, value) => {
          target.setHeader(key, header(key, value));
          return proxy;
        };
      if (name === "writeHead")
        return (status, reasonOrHeaders, fields) => {
          const reason =
            typeof reasonOrHeaders === "string" ? reasonOrHeaders : undefined;
          const source = reason ? fields : reasonOrHeaders;
          const headers = Array.isArray(source)
            ? Object.fromEntries(
                Array.from({ length: source.length / 2 }, (_, i) => [
                  source[i * 2],
                  source[i * 2 + 1],
                ]),
              )
            : (source ?? {});
          const values = Object.fromEntries(
            Object.entries(headers).map(([key, value]) => [
              key,
              header(key, value),
            ]),
          );
          // JSON error envelopes gain correlation fields at end(); do not send a
          // stale byte count before that transformation has happened.
          if (status >= 400) {
            for (const key of Object.keys(values))
              if (key.toLowerCase() === "content-length") delete values[key];
            target.removeHeader("Content-Length");
          }
          for (const [key, value] of Object.entries(fixed)) values[key] = value;
          values["Access-Control-Expose-Headers"] = expose(
            values["Access-Control-Expose-Headers"] ??
              values["access-control-expose-headers"],
          );
          if (reason) target.writeHead(status, reason, values);
          else target.writeHead(status, values);
          return proxy;
        };
      if (name === "end")
        return (body, encoding, callback) => {
          if (
            target.statusCode >= 400 &&
            String(target.getHeader("Content-Type")).includes(
              "application/json",
            ) &&
            (typeof body === "string" || Buffer.isBuffer(body))
          ) {
            try {
              body = JSON.stringify(
                errorEnvelope(JSON.parse(body.toString()), trace),
              );
              if (!target.headersSent && target.hasHeader("Content-Length"))
                target.setHeader("Content-Length", Buffer.byteLength(body));
            } catch {
              /* A non-JSON response keeps its existing transport behavior. */
            }
          }
          return target.end(body, encoding, callback);
        };
      const value = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return proxy;
}
export function withRequestTrace(
  handler,
  { logger = (value) => console.info(JSON.stringify(value)) } = {},
) {
  return function tracedRequest(request, response) {
    const trace = traceForRequest(request),
      started = performance.now(),
      wrapped = traceResponse(response, trace);
    const finishMetric = operationalMetrics.beginRequest();
    const metric = (status) => finishMetric({ method: request.method, path: request.url, status, durationMs: performance.now() - started });
    response.once("close", () => metric(response.writableFinished ? response.statusCode : 499));
    response.once("finish", () => {
      metric(response.statusCode);
      try {
        logger({
          event: "http_request",
          requestId: trace.requestId,
          trace_id: trace.traceId,
          method: /^[A-Z]{1,12}$/.test(request.method ?? "")
            ? request.method
            : "UNKNOWN",
          status: response.statusCode,
          durationMs: Math.round(performance.now() - started),
        });
      } catch {
        /* Logging never changes a business acknowledgement. */
      }
    });
    return context.run(trace, () => handler(request, wrapped));
  };
}
