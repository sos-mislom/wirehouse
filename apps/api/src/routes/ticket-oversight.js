import { parseJsonBody } from "../http/body.js";
import { requireContext, contextCan } from "../domain/context-access.js";
import { requiredRecord } from "../domain/accounting.js";
import { ticketRelations, linkParentTicket } from "../domain/ticket-links.js";
import { ticketSlaView } from "../domain/ticket-sla.js";
import { ticketOversightReport } from "../domain/ticket-oversight.js";
import { ticketOversightFile } from "../services/ticket-oversight-report.js";

export function createTicketOversightRoutes({ db, requireAuth, ok, json }) {
  return async (request, response, url) => {
    const record = url.pathname.match(
        /^\/api\/tickets\/([a-zA-Z0-9-]+)\/control$/,
      ),
      parent = url.pathname.match(/^\/api\/tickets\/([a-zA-Z0-9-]+)\/parent$/);
    if (
      !record &&
      !parent &&
      !["/api/tickets/oversight", "/api/tickets/oversight.xlsx"].includes(
        url.pathname,
      )
    )
      return false;
    const actor = requireAuth(request, response);
    if (!actor) return true;
    try {
      if (
        url.pathname === "/api/tickets/oversight" &&
        request.method === "GET"
      ) {
        ok(response, ticketOversightReport(db, actor, url.searchParams));
        return true;
      }
      if (
        url.pathname === "/api/tickets/oversight.xlsx" &&
        request.method === "GET"
      ) {
        const content = await ticketOversightFile(
          ticketOversightReport(db, actor, url.searchParams),
        );
        response.writeHead(200, {
          "Access-Control-Allow-Origin": "*",
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": "attachment; filename=ticket-oversight.xlsx",
          "Cache-Control": "no-store",
        });
        response.end(content);
        return true;
      }
      if (!record && !parent) {
        json(response, 405, {
          error: "Метод не поддерживается",
          code: "METHOD_NOT_ALLOWED",
        });
        return true;
      }
      const id = (record ?? parent)[1],
        ticket = requiredRecord(db, "tickets", id);
      requireContext(db, actor, "workspace.read", "tickets", id);
      if (actor.role === "worker" && ticket.assigned_to !== actor.id)
        throw Object.assign(new Error("Заявка назначена другому сотруднику"), {
          status: 403,
          code: "FORBIDDEN",
        });
      if (record && request.method === "GET") {
        ok(response, {
          capabilities: {
            edit:
              ["admin", "manager"].includes(actor.role) &&
              contextCan(db, actor, "tickets.write", "tickets", id),
          },
          sla: ticketSlaView(db, ticket),
          relations: ticketRelations(db, actor, id),
          preferredVisit: ticket.preferred_visit ?? null,
          ticketTypeTitle: ticket.ticket_type_snapshot?.title ?? null,
          fieldDefinitions: ticket.ticket_type_snapshot?.fields ?? [],
          customFields: ticket.custom_fields ?? {},
        });
        return true;
      }
      if (parent && request.method === "POST") {
        const body = await parseJsonBody(request);
        const item = db.transaction(() =>
          linkParentTicket(db, actor, id, body),
        );
        ok(response, { item });
        return true;
      }
      json(response, 404, { error: "Маршрут не найден", code: "NOT_FOUND" });
    } catch (error) {
      json(response, error.status ?? 400, {
        error: error.message,
        code: error.code ?? "TICKET_CONTROL_FAILED",
      });
    }
    return true;
  };
}
