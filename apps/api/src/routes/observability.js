import { parseJsonBody } from "../http/body.js";
import { currentRequestTrace } from "../http/request-trace.js";

export function createObservabilityRoutes({ db, monitor, requireAuth, ok, json }) {
  return async (request, response, url) => {
    const diagnostic = request.method === "POST" && url.pathname === "/api/diagnostics";
    const status = request.method === "GET" && url.pathname === "/api/system/observability";
    if (!diagnostic && !status) return false;
    const actor = requireAuth(request, response);
    if (!actor) return true;
    if (status) {
      if (actor.role !== "admin") {
        json(response, 403, { error: "Нет доступа к состоянию системы", code: "OBSERVABILITY_FORBIDDEN" });
        return true;
      }
      response.setHeader("Cache-Control", "no-store");
      ok(response, await monitor.snapshot());
      return true;
    }
    const input = await parseJsonBody(request);
    const trace = currentRequestTrace();
    const accepted = await db.operationalDiagnostic({ ...input, userId: actor.id, sessionId: actor.authSessionId, requestId: trace.requestId, traceId: trace.traceId });
    if (!accepted) {
      json(response, 429, { error: "Повторите позже", code: "DIAGNOSTICS_RATE_LIMIT" });
      return true;
    }
    response.writeHead(204, { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    response.end();
    return true;
  };
}
