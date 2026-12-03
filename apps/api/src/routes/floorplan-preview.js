import { floorplanPreview, fullFloorplan, listFloorplans } from "../domain/floorplan-preview.js";

export function createFloorplanPreviewRoutes({ db, requireAuth, ok, json }) {
  return async function floorplanPreviewRoutes(request, response, url) {
    const list = url.pathname === "/api/floorplans";
    const match = url.pathname.match(/^\/api\/floorplans\/([a-zA-Z0-9-]+)(\/thumbnail\.svg|\/full)?$/);
    if (!list && !match) return false;
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    const actor = requireAuth(request, response);
    if (!actor) return true;
    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      json(response, 405, { error: "Метод не поддерживается", code: "METHOD_NOT_ALLOWED" }); return true;
    }
    try {
      if (list) {
        ok(response, { items: listFloorplans(db, actor, url.searchParams.get("propertyId"), url.searchParams.get("buildingId"), url.searchParams.get("unitId")) });
        return true;
      }
      if (match[2] === "/full") {
        ok(response, { item: fullFloorplan(db, actor, match[1]) }); return true;
      }
      const preview = floorplanPreview(db, actor, match[1]);
      if (!match[2]) ok(response, { item: preview.metadata });
      else if (!preview.svg) json(response, 404, { error: "Миниатюра геометрии недоступна", code: "THUMBNAIL_UNAVAILABLE", truncated: preview.metadata.truncated });
      else {
        response.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
        response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'none'; style-src 'none'; img-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; sandbox");
        response.setHeader("Content-Disposition", 'inline; filename="plan-thumbnail.svg"');
        response.setHeader("X-Preview-Truncated", String(preview.metadata.truncated));
        response.setHeader("Content-Length", Buffer.byteLength(preview.svg));
        response.writeHead(200); response.end(preview.svg);
      }
    } catch (error) {
      if (!error.status) throw error;
      json(response, error.status, { error: error.message, code: error.code ?? "FLOORPLAN_PREVIEW_FAILED" });
    }
    return true;
  };
}
