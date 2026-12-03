import { parseJsonBody } from "../http/body.js";
import { handoverCandidates, openHandoverTicket } from "../domain/handover.js";
import { handoversWorkspace, handoverDetails, createHandover, updateHandover, answerHandoverChecklist, transitionHandover, createHandoverDefect, updateHandoverDefect, transitionHandoverDefect, notifyHandover } from "../domain/handover.js";
import { generateHandoverProtocol } from "../services/handover-protocol.js";

export function createHandoverRoutes({ db, requireAuth, ok, json, dispatchNotification, fileStorage }) {
  return async (request, response, url) => {
    if (!/^\/api\/handovers(?:\/|$)/.test(url.pathname)) return false;
    const actor = requireAuth(request, response); if (!actor) return true;
    try {
      const path = url.pathname, method = request.method;
      const protocol = path.match(/^\/api\/handovers\/([a-zA-Z0-9-]+)\/protocol$/);
      const match = path.match(/^\/api\/handovers\/([a-zA-Z0-9-]+)(?:\/(checklist|transitions|defects)(?:\/([a-zA-Z0-9-]+)(?:\/(transitions|ticket))?)?)?$/);
      if (path === "/api/handovers" && method === "GET") ok(response, handoversWorkspace(db, actor, Object.fromEntries(url.searchParams)));
      else if (protocol && method === "POST") ok(response, await generateHandoverProtocol(db, actor, protocol[1], await parseJsonBody(request), fileStorage));
      else if (path === "/api/handovers/candidates" && method === "GET")
        ok(response, handoverCandidates(db, actor, url.searchParams.get("unitId"), url.searchParams.get("leaseId")));
      else if (path === "/api/handovers" && method === "POST") {
        const item = createHandover(db, actor, await parseJsonBody(request));
        await notifyHandover(db, actor, item, dispatchNotification); ok(response, { item });
      } else if (match && !match[2] && method === "GET") ok(response, { item: handoverDetails(db, actor, match[1]) });
      else if (match && !match[2] && method === "PUT") {
        const item = updateHandover(db, actor, match[1], await parseJsonBody(request));
        await notifyHandover(db, actor, item, dispatchNotification); ok(response, { item });
      } else if (match && match[2] === "checklist" && !match[3] && method === "PUT")
        ok(response, { item: answerHandoverChecklist(db, actor, match[1], await parseJsonBody(request)) });
      else if (match && match[2] === "transitions" && !match[3] && method === "POST") {
        const item = transitionHandover(db, actor, match[1], await parseJsonBody(request));
        await notifyHandover(db, actor, item, dispatchNotification); ok(response, { item });
      } else if (match && match[2] === "defects" && !match[3] && method === "POST")
        ok(response, { item: createHandoverDefect(db, actor, match[1], await parseJsonBody(request)) });
      else if (match && match[2] === "defects" && match[3] && !match[4] && method === "PUT")
        ok(response, { item: updateHandoverDefect(db, actor, match[1], match[3], await parseJsonBody(request)) });
      else if (match && match[2] === "defects" && match[3] && match[4] === "transitions" && method === "POST")
        ok(response, { item: transitionHandoverDefect(db, actor, match[1], match[3], await parseJsonBody(request)) });
      else if (match && match[2] === "defects" && match[3] && match[4] === "ticket" && method === "POST")
        ok(response, { item: openHandoverTicket(db, actor, match[1], match[3], await parseJsonBody(request)) });
      else json(response, 404, { error: "Маршрут осмотра не найден", code: "NOT_FOUND" });
    } catch (error) {
      json(response, error.status ?? 400, { error: error.message, code: error.code ?? "INVALID_REQUEST", ...(error.fields ? { fields: error.fields } : {}) });
    }
    return true;
  };
}
