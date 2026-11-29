import fs from "node:fs/promises";
import crypto from "node:crypto";

// Public, immutable release documentation. Never reads the database, current
// request credentials, environment configuration, or live session state.
export function createOpenApiRoutes({
  specUrl = new URL("../../../../docs/api/openapi.json", import.meta.url),
} = {}) {
  let cached;
  const load = () => {
    cached ??= fs
      .readFile(specUrl)
      .then((body) => {
        const value = JSON.parse(body.toString("utf8"));
        if (value.openapi !== "3.1.1" || !value.paths || !value.info)
          throw new Error("INVALID_STATIC_SPEC");
        return {
          body,
          etag: `"${crypto.createHash("sha256").update(body).digest("hex")}"`,
        };
      })
      .catch((error) => {
        cached = undefined;
        throw error;
      });
    return cached;
  };
  return async function openApiRoutes(request, response, url) {
    if (url.pathname !== "/api/openapi.json") return false;
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Allow", "GET, HEAD");
    if (!["GET", "HEAD"].includes(request.method)) {
      response.writeHead(405, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(
        JSON.stringify({
          error: "Метод не поддерживается",
          code: "METHOD_NOT_ALLOWED",
        }),
      );
      return true;
    }
    try {
      const { body, etag } = await load();
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.setHeader("Cache-Control", "public, max-age=300");
      response.setHeader("ETag", etag);
      const supplied = String(request.headers["if-none-match"] ?? "")
        .split(",")
        .map((v) => v.trim().replace(/^W\//, ""));
      if (supplied.includes(etag) || supplied.includes("*")) {
        response.writeHead(304);
        response.end();
        return true;
      }
      response.setHeader("Content-Length", body.length);
      response.writeHead(200);
      response.end(request.method === "HEAD" ? undefined : body);
    } catch (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 503, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(
        request.method === "HEAD"
          ? undefined
          : JSON.stringify({
              error: "Документация выпуска недоступна",
              code: "OPENAPI_UNAVAILABLE",
            }),
      );
    }
    return true;
  };
}
