import { notificationPreferenceInput } from "../../../../packages/contracts/src/notifications.ts";
import { parseDto, parseJsonBody } from "../http/body.js";
import { config } from "../config.js";

export function createNotificationSettingsRoutes({
  db,
  requireAuth,
  ok,
  json,
  pushAvailable = false,
}) {
  return async (request, response, url) => {
    if (
      ![
        "/api/notifications/preferences",
        "/api/notifications/deliveries",
      ].includes(url.pathname)
    )
      return false;
    const actor = requireAuth(request, response);
    if (!actor) return true;
    if (url.pathname.endsWith("/preferences")) {
      if (request.method === "GET") {
        ok(response, {
          ...db.getNotificationPreferences(actor.id),
          inboxRequired: true,
          channels: {
            pushAvailable,
            emailAvailable: Boolean(
              config.smtpHost && config.notificationChannels.includes("email"),
            ),
            emailAddressAvailable: Boolean(actor.email),
          },
        });
        return true;
      }
      if (request.method === "PUT") {
        const input = parseDto(
          notificationPreferenceInput,
          await parseJsonBody(request),
        );
        ok(response, db.saveNotificationPreferences(actor.id, input));
        return true;
      }
    }
    if (request.method === "GET" && url.pathname.endsWith("/deliveries")) {
      if (actor.role !== "admin") {
        json(response, 403, {
          error: "Журнал доставки доступен администратору",
          code: "FORBIDDEN",
        });
        return true;
      }
      const status = url.searchParams.get("status") ?? "";
      const channel = url.searchParams.get("channel") ?? "";
      const offset = Math.max(
        0,
        Math.min(100000, Number(url.searchParams.get("offset")) || 0),
      );
      const events = new Map(db.data.notification_events.map((r) => [r.id, r]));
      const attempts = new Map();
      for (const row of db.data.notification_attempts)
        attempts.set(row.deliveryId, row);
      const rows = db.data.notification_deliveries
        .filter(
          (r) =>
            r.channel !== "in_app" &&
            (!status || r.status === status) &&
            (!channel || r.channel === channel),
        )
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((r) => {
          const attempt = attempts.get(r.id);
          return {
            id: r.id,
            createdAt: r.created_at,
            type: events.get(r.notification_id)?.type ?? "notification",
            channel: r.channel,
            status: r.status,
            attempts: r.attempts,
            errorCode: r.error
              ? /^[A-Z][A-Z0-9_]{0,79}$/.test(r.error)
                ? r.error
                : "LEGACY_DELIVERY_FAILURE"
              : null,
            finishedAt: attempt?.finishedAt ?? null,
            outcomes: attempt?.outcomes ?? [],
          };
        });
      // Deliberately excludes title/body, recipient name/email and device token.
      ok(response, {
        items: rows.slice(offset, offset + 50),
        total: rows.length,
        offset,
        limit: 50,
      });
      return true;
    }
    json(response, 405, {
      error: "Метод не поддерживается",
      code: "METHOD_NOT_ALLOWED",
    });
    return true;
  };
}
