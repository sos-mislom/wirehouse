import { operationsScope } from "../operations.js";
import { contextCan } from "./context-access.js";
import { businessError } from "./accounting.js";

const WIDTH = 320, HEIGHT = 240, MARGIN = 12;
const MAX_SHAPES = 15000, MAX_SOURCE_POINTS = 100000;
const MAX_PREVIEW_POINTS = 2000, MAX_SVG_BYTES = 64 * 1024;
const PREFIX = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><rect width="320" height="240" fill="#f7f8fa"/><g fill="none" stroke="#00856b" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">`;
const SUFFIX = "</g></svg>";
const finitePoint = point => point && typeof point.x === "number" && typeof point.y === "number" && Number.isFinite(point.x) && Number.isFinite(point.y) && Math.abs(point.x) <= 1e9 && Math.abs(point.y) <= 1e9;

function visibleShape(db, actor, plan, shape) {
  if (shape.unitId) {
    const unit = db.getById("units", shape.unitId);
    if (!unit || unit.property_id !== plan.propertyId || !contextCan(db, actor, "workspace.read", "units", unit.id)) return false;
  }
  if (shape.equipmentId) {
    const equipment = db.getById("equipment", shape.equipmentId);
    if (!equipment || equipment.propertyId !== plan.propertyId || !contextCan(db, actor, "workspace.read", "equipment", equipment.id)) return false;
  }
  return true;
}

/** Fixed-size, geometry-only preview. Never embeds or retrieves a plan's image. */
export function floorplanPreview(db, actor, id) {
  const plan = db.getById("floor_plans", id);
  if (!actor || actor.is_active === 0 || actor.role === "tenant")
    throw businessError("Нет доступа к плану", 403, "FLOORPLAN_FORBIDDEN");
  if (!plan) throw businessError("План не найден", 404, "NOT_FOUND");
  if (!operationsScope(db, actor)(plan.propertyId) || (plan.unitId && !contextCan(db, actor, "workspace.read", "units", plan.unitId)))
    throw businessError("Нет доступа к плану", 403, "FLOORPLAN_FORBIDDEN");

  const source = Array.isArray(plan.geometry) ? plan.geometry : [];
  let shapeCount = 0, pointCount = 0, sourcePoints = 0, remaining = MAX_PREVIEW_POINTS;
  let truncated = source.length > MAX_SHAPES;
  const selected = [];
  for (const shape of source.slice(0, MAX_SHAPES)) {
    if (!shape || !visibleShape(db, actor, plan, shape) || !Array.isArray(shape.points)) continue;
    sourcePoints += shape.points.length;
    if (sourcePoints > MAX_SOURCE_POINTS) { truncated = true; break; }
    if (!shape.points.every(finitePoint)) { truncated = true; continue; }
    shapeCount++; pointCount += shape.points.length;
    if (!["polygon", "polyline"].includes(shape.type)) continue;
    const minimum = shape.type === "polygon" ? 3 : 2;
    if (shape.points.length < minimum) continue;
    if (remaining < minimum) { truncated = true; continue; }
    const count = Math.min(shape.points.length, remaining);
    // Uniform sampling keeps both endpoints; a polygon closes by SVG semantics.
    const points = count === shape.points.length ? shape.points : Array.from({ length: count }, (_, index) => shape.points[Math.floor(index * (shape.points.length - 1) / (count - 1))]);
    if (count < shape.points.length) truncated = true;
    selected.push({ type: shape.type, points }); remaining -= count;
  }

  let svg = null;
  if (selected.length) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const shape of selected) for (const point of shape.points) {
      minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
    }
    const scale = Math.min((WIDTH - MARGIN * 2) / Math.max(maxX - minX, 1), (HEIGHT - MARGIN * 2) / Math.max(maxY - minY, 1));
    const left = (WIDTH - (maxX - minX) * scale) / 2, top = (HEIGHT - (maxY - minY) * scale) / 2;
    let body = PREFIX, rendered = 0;
    for (const shape of selected) {
      const points = shape.points.map(point => `${Number((left + (point.x - minX) * scale).toFixed(2))},${Number((top + (point.y - minY) * scale).toFixed(2))}`).join(" ");
      const element = `<${shape.type} points="${points}"/>`;
      if (Buffer.byteLength(body + element + SUFFIX) > MAX_SVG_BYTES) { truncated = true; break; }
      body += element; rendered++;
    }
    if (rendered) svg = body + SUFFIX;
  }
  return {
    metadata: {
      id: plan.id, name: plan.name, version: plan.version ?? 1, updatedAt: plan.updatedAt,
      kind: plan.floorId ? "floor" : plan.buildingId ? "building" : "site",
      buildingId: plan.buildingId ?? (plan.floorId ? db.getById("entrances", db.getById("floors", plan.floorId)?.entranceId)?.buildingId : null) ?? null, floorId: plan.floorId ?? null,
      hasImage: Boolean(plan.image), geometryCounts: { shapes: shapeCount, points: pointCount },
      thumbnailAvailable: Boolean(svg), truncated,
      thumbnail: { width: WIDTH, height: HEIGHT, format: "image/svg+xml", geometryOnly: true },
    },
    svg,
  };
}
