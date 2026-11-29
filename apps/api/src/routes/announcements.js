import {
  announcementOptions,
  previewAnnouncement,
  canReadAnnouncement,
} from "../domain/announcements.js";
import { parseJsonBody } from "../http/body.js";

export function createAnnouncementRoutes({ db, requireAuth, ok, json }) {
  return async (request, response, url) => {
    if (!url.pathname.startsWith("/api/announcements/")) return false;
    const actor = requireAuth(request, response);
    if (!actor) return true;
    try {
      if (
        request.method === "GET" &&
        url.pathname === "/api/announcements/options"
      ) {
        ok(
          response,
          announcementOptions(db, actor, url.searchParams.get("propertyId")),
        );
        return true;
      }
      if (
        request.method === "POST" &&
        url.pathname === "/api/announcements/preview"
      ) {
        const { recipientUsers, ...preview } = previewAnnouncement(
          db,
          actor,
          await parseJsonBody(request),
        );
        ok(response, preview);
        return true;
      }
      const match = url.pathname.match(
        /^\/api\/announcements\/([a-zA-Z0-9-]+)$/,
      );
      if (request.method === "GET" && match) {
        const item = db.getById("announcements", match[1]);
        if (!canReadAnnouncement(db, actor, item)) {
          json(response, 404, {
            error: "Объявление недоступно",
            code: "ANNOUNCEMENT_UNAVAILABLE",
          });
          return true;
        }
        const { recipientIds, filters, ...visible } = item;
        ok(response, { item: visible });
        return true;
      }
      json(response, 404, { error: "Не найдено", code: "NOT_FOUND" });
    } catch (error) {
      json(response, error.status ?? 400, {
        error: error.message,
        code: error.code ?? "ANNOUNCEMENT_INVALID",
        ...(error.fields ? { fields: error.fields } : {}),
      });
    }
    return true;
  };
}
