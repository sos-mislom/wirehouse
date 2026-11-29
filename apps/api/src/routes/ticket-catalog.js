import { parseJsonBody } from "../http/body.js";
import { ticketCatalogFor, saveTicketType } from "../domain/ticket-catalog.js";
export function createTicketCatalogRoutes({ db, requireAuth, ok, json }) {
  return async (request, response, url) => {
    if (!/^\/api\/ticket-types(?:\/|$)/.test(url.pathname)) return false;
    const actor = requireAuth(request, response);
    if (!actor) return true;
    try {
      if (request.method === "GET" && url.pathname === "/api/ticket-types") {
        const all = url.searchParams.get("all") === "true";
        if (all && !["admin", "manager"].includes(actor.role)) {
          json(response, 403, {
            error: "Нет доступа к настройке типов",
            code: "FORBIDDEN",
          });
          return true;
        }
        ok(response, {
          items: ticketCatalogFor(db, actor, {
            all,
            propertyId: url.searchParams.get("propertyId"),
          }),
        });
        return true;
      }
      const match = url.pathname.match(
        /^\/api\/ticket-types(?:\/([a-zA-Z0-9-]+))?$/,
      );
      if (request.method === "POST" && match) {
        ok(response, {
          item: saveTicketType(
            db,
            actor,
            match[1] ?? null,
            await parseJsonBody(request),
          ),
        });
        return true;
      }
      json(response, 404, { error: "Маршрут не найден", code: "NOT_FOUND" });
    } catch (error) {
      json(response, error.status ?? 400, {
        error: error.message,
        code: error.code ?? "INVALID_TICKET_TYPE",
        ...(error.fields ? { fields: error.fields } : {}),
      });
    }
    return true;
  };
}
