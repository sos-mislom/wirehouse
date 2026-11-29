import {
  equipmentHierarchy,
  saveHierarchy,
} from "../domain/equipment-hierarchy.js";
import { parseJsonBody } from "../http/body.js";
export function createEquipmentHierarchyRoutes({ db, requireAuth, ok, json }) {
  return async (request, response, url) => {
    if (!url.pathname.startsWith("/api/equipment-hierarchy")) return false;
    const actor = requireAuth(request, response);
    if (!actor) return true;
    try {
      if (
        request.method === "GET" &&
        url.pathname === "/api/equipment-hierarchy"
      ) {
        ok(
          response,
          equipmentHierarchy(db, actor, url.searchParams.get("propertyId")),
        );
        return true;
      }
      const match = url.pathname.match(
        /^\/api\/equipment-hierarchy\/(zones|systems)(?:\/([a-zA-Z0-9-]+))?$/,
      );
      if (request.method === "POST" && match) {
        ok(response, {
          item: saveHierarchy(
            db,
            actor,
            match[1],
            match[2] ?? null,
            await parseJsonBody(request),
          ),
        });
        return true;
      }
      json(response, 404, { error: "Не найдено", code: "NOT_FOUND" });
    } catch (e) {
      json(response, e.status ?? 400, {
        error: e.message,
        code: e.code ?? "EQUIPMENT_CONTEXT_INVALID",
        ...(e.fields ? { fields: e.fields } : {}),
      });
    }
    return true;
  };
}
