import { workflowView } from "../domain/ticket-view.js";
import { dispatchWorkspace, saveDispatch } from "../domain/dispatch.js";
import { parseJsonBody } from "../http/body.js";
import { requireContext } from "../domain/context-access.js";
import { businessError } from "../domain/accounting.js";
import {
  workflowFor,
  saveTerms,
  decideTicket,
} from "../domain/ticket-workflow.js";
import {
  readingsWorkspace,
  saveReadingPeriod,
  submitReading,
  reviewReading,
  correctReadingPhoto,
} from "../domain/readings.js";
import {
  maintenanceProgress,
  maintenanceOptions,
  changeMaintenanceTask,
} from "../domain/maintenance-progress.js";
import { maintenanceReportFile } from "../services/maintenance-report.js";
import { submitReadingWithPhoto } from "../services/reading-photo-upload.js";
import {correctReadingWithPhoto} from '../services/reading-photo-correction.js';
export function createBusinessWorkflowRoutes({
  db,
  requireAuth,
  ok,
  json,
  notifyTicketEvent,
  notifyReadingEvent,
  fileStorage,
  sanitizeFilename,
}) {
  return async (request, response, url) => {
    const path = url.pathname,
      method = request.method;
    const workflow = path.match(
        /^\/api\/tickets\/([a-zA-Z0-9-]+)\/workflow(?:\/(terms|decision))?$/,
      ),
      review = path.match(
        /^\/api\/readings\/submissions\/([a-zA-Z0-9-]+)\/review$/,
      ),
      correctPhoto = path.match(
        /^\/api\/readings\/submissions\/([a-zA-Z0-9-]+)\/photo$/,
      ),
      change = path.match(
        /^\/api\/maintenance\/tickets\/([a-zA-Z0-9-]+)\/change$/,
      );
    if (
      !workflow &&
      !path.startsWith("/api/dispatch") &&
      !path.startsWith("/api/readings") &&
      !change &&
      ![
        "/api/maintenance/progress",
        "/api/maintenance/progress.xlsx",
        "/api/maintenance/options",
      ].includes(path)
    )
      return false;
    const actor = requireAuth(request, response);
    if (!actor) return true;
    try {
      if (path === "/api/dispatch" && method === "GET") {
        ok(response, dispatchWorkspace(db, actor));
        return true;
      }
      const dispatch = path.match(
        /^\/api\/dispatch\/(teams|rules)(?:\/([a-zA-Z0-9-]+))?$/,
      );
      if (dispatch && method === "POST") {
        const body = await parseJsonBody(request);
        const item = db.transaction(() =>
          saveDispatch(db, actor, dispatch[1], dispatch[2] ?? null, body),
        );
        ok(response, { item });
        return true;
      }
      if (workflow) {
        requireContext(db, actor, "workspace.read", "tickets", workflow[1]);
        const ticket = db.getById("tickets", workflow[1]);
        if (actor.role === "worker" && ticket.assigned_to !== actor.id)
          throw businessError("Заявка назначена другому исполнителю", 403);
        if (method === "GET" && !workflow[2]) {
          ok(response, workflowView(db, actor, workflow[1]));
          return true;
        }
        if (method === "POST" && workflow[2]) {
          const body = await parseJsonBody(request);
          db.transaction(() =>
            workflow[2] === "terms"
              ? saveTerms(db, actor, workflow[1], body)
              : decideTicket(db, actor, workflow[1], body),
          );
          const view = workflowView(db, actor, workflow[1]);
          await notifyTicketEvent({
            ticket: db.getById("tickets", workflow[1]),
            type: "ticket_updated",
            title: `${ticket.number} · ${ticket.title}`,
            message:
              workflow[2] === "terms"
                ? (view.item.state === "awaiting_approval" ? "Требуется согласование условий работы" : "Условия работы обновлены")
                : ({
                    start: "Работа начата",
                    resume: "Работа продолжена",
                    pause: "Работа приостановлена",
                    submit: "Результат передан на приёмку",
                    accept: "Работа выполнена и принята",
                    return: "Работа возвращена исполнителю",
                    close: "Заявка закрыта",
                    refuse: "Исполнитель отказался от работы",
                    approve: "Работа согласована",
                    decline: "Работа не согласована",
                    confirm_payment: "Оплата подтверждена",
                    revoke_payment: "Подтверждение оплаты отменено",
                  }[body.action] ?? "Заявка обновлена"),
            actor,
          });
          ok(response, view);
          return true;
        }
      }
      if (path === "/api/readings" && method === "GET") {
        ok(response, readingsWorkspace(db, actor));
        return true;
      }
      if (correctPhoto && method === "PUT") {
        const body = await parseJsonBody(request);
        ok(response, {
          item: body.photo ? await correctReadingWithPhoto({db,actor,id:correctPhoto[1],body,fileStorage,sanitizeFilename}) : db.transaction(() =>
            correctReadingPhoto(db, actor, correctPhoto[1], body),
          ),
        });
        return true;
      }
      if (path === "/api/maintenance/progress" && method === "GET") {
        ok(
          response,
          maintenanceProgress(db, actor, Object.fromEntries(url.searchParams)),
        );
        return true;
      }
      if (path === "/api/maintenance/options" && method === "GET") {
        ok(response, maintenanceOptions(db, actor));
        return true;
      }
      if (path === "/api/maintenance/progress.xlsx" && method === "GET") {
        const file = await maintenanceReportFile(
          db,
          actor,
          Object.fromEntries(url.searchParams),
        );
        response.writeHead(200, {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition":
            'attachment; filename="maintenance-progress.xlsx"',
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Expose-Headers": "Content-Disposition",
        });
        response.end(file);
        return true;
      }
      if (method === "POST") {
        const body = await parseJsonBody(request);
        if (path === "/api/readings/submissions/with-photo") {
          const item = await submitReadingWithPhoto({ db, actor, body, fileStorage,
            sanitizeFilename, notifyReadingEvent });
          ok(response, { item });
          return true;
        }
        const fn =
          path === "/api/readings/periods"
            ? () => saveReadingPeriod(db, actor, body)
            : path === "/api/readings/submissions"
              ? () => submitReading(db, actor, body)
              : review
                ? () => reviewReading(db, actor, review[1], body)
                : change
                  ? () => changeMaintenanceTask(db, actor, change[1], body)
                  : null;
        if (fn) {
          const item = db.transaction(fn);
          if (path === "/api/readings/submissions" || review)
            await notifyReadingEvent({
              submission: item,
              type: review
                ? body.accepted
                  ? "reading_accepted"
                  : "reading_rejected"
                : "reading_submitted",
              actor,
            });
          if (change && body.toDate)
            await notifyTicketEvent({
              ticket: item,
              type: "ticket_updated",
              title: item.number + " · " + item.title,
              message: "Изменён срок выполнения задания ППР. Новый срок указан в карточке.",
              actor,
            });
          ok(response, { item: change ? {
            id: item.id, updatedAt: item.updated_at, updated_at: item.updated_at,
            slaDueAt: item.sla_due_at, sla_due_at: item.sla_due_at,
          } : item });
          return true;
        }
      }
      throw businessError("Маршрут не найден", 404);
    } catch (error) {
      json(response, error.status ?? 400, {
        error: error.message,
        code: error.code ?? "INVALID_REQUEST",
      });
    }
    return true;
  };
}
