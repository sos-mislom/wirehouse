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

function requireStaff(actor) {
  if (!actor || actor.is_active === 0 || actor.role === "tenant")
    throw businessError("Нет доступа к плану", 403, "FLOORPLAN_FORBIDDEN");
}

function readablePlan(db, actor, id) {
  requireStaff(actor);
  const plan = db.getById("floor_plans", id);
  if (!plan) throw businessError("План не найден", 404, "NOT_FOUND");
  if (!operationsScope(db, actor)(plan.propertyId) || (plan.unitId && !contextCan(db, actor, "workspace.read", "units", plan.unitId)))
    throw businessError("Нет доступа к плану", 403, "FLOORPLAN_FORBIDDEN");
  return plan;
}

function buildingFor(db, plan) {
  return plan.buildingId ?? (plan.floorId ? db.getById("entrances", db.getById("floors", plan.floorId)?.entranceId)?.buildingId : null) ?? null;
}

export function listFloorplans(db, actor, propertyId, buildingId, unitId) {
  requireStaff(actor);
  if (!propertyId) throw businessError("Выберите объект", 400, "PROPERTY_REQUIRED");
  if (!operationsScope(db, actor)(propertyId)) throw businessError("Нет доступа к плану", 403, "FLOORPLAN_FORBIDDEN");
  const unit = unitId ? db.getById("units", unitId) : null;
  if (unitId && (!unit || unit.property_id !== propertyId || !contextCan(db, actor, "workspace.read", "units", unitId)))
    throw businessError("Нет доступа к помещению", 403, "FLOORPLAN_FORBIDDEN");
  let plans = db.data.floor_plans.filter(plan => plan.propertyId === propertyId &&
    (!buildingId || buildingFor(db, plan) === buildingId) &&
    (!plan.unitId || contextCan(db, actor, "workspace.read", "units", plan.unitId)));
  if (unit) {
    const unitBuilding = buildingFor(db, { floorId: unit.floor_id });
    const rank = plan => {
      if (plan.unitId && plan.unitId !== unitId) return 4;
      if (plan.unitId === unitId || plan.geometry?.some(shape => shape?.unitId === unitId && visibleShape(db, actor, plan, shape)) ||
        plan.markers?.some(marker => marker?.unitId === unitId)) return 0;
      if (plan.floorId && plan.floorId === unit.floor_id) return 1;
      if (!plan.floorId && plan.buildingId && plan.buildingId === unitBuilding) return 2;
      return !plan.floorId && !plan.buildingId ? 3 : 4;
    };
    plans = plans.map(plan => ({ plan, rank: rank(plan) })).filter(item => item.rank < 4)
      .sort((a, b) => a.rank - b.rank || Number(a.plan.isDefault === true) - Number(b.plan.isDefault === true) ||
        (b.plan.updatedAt ?? "").localeCompare(a.plan.updatedAt ?? "") || a.plan.id.localeCompare(b.plan.id))
      .map(item => item.plan);
  }
  return plans.map(plan => previewFor(db, actor, plan, false).metadata);
}

export function fullFloorplan(db, actor, id) {
  const plan = readablePlan(db, actor, id);
  const geometry = (plan.geometry ?? []).filter(shape => shape && visibleShape(db, actor, plan, shape));
  return {
    id: plan.id, propertyId: plan.propertyId, name: plan.name,
    buildingId: buildingFor(db, plan), floorId: plan.floorId ?? null,
    kind: plan.floorId ? "floor" : plan.buildingId ? "building" : "site",
    isDefault: plan.isDefault === true, image: plan.image ?? "",
    geometry, layers: [...new Set(geometry.map(shape => shape.layer))],
    markers: (plan.markers ?? []).filter(marker => marker?.unitId && visibleShape(db, actor, plan, marker)),
    version: plan.version ?? 1, updatedAt: plan.updatedAt, sourceName: plan.sourceName ?? "",
  };
}

/** Fixed-size, geometry-only preview. Never embeds or retrieves a plan's image. */
export function floorplanPreview(db, actor, id) {
  return previewFor(db, actor, readablePlan(db, actor, id), true);
}

function previewFor(db, actor, plan, render) {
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
    if (render) {
      const points = count === shape.points.length ? shape.points : Array.from({ length: count }, (_, index) => shape.points[Math.floor(index * (shape.points.length - 1) / (count - 1))]);
      selected.push({ type: shape.type, points });
    }
    if (count < shape.points.length) truncated = true;
    remaining -= count;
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
      id: plan.id, name: plan.name, version: plan.version ?? 1, updatedAt: plan.updatedAt, propertyId: plan.propertyId, isDefault: plan.isDefault === true,
      kind: plan.floorId ? "floor" : plan.buildingId ? "building" : "site",
      buildingId: buildingFor(db, plan), floorId: plan.floorId ?? null,
      hasImage: plan.hasImage ?? Boolean(plan.image), geometryCounts: { shapes: shapeCount, points: pointCount },
      thumbnailAvailable: render ? Boolean(svg) : remaining < MAX_PREVIEW_POINTS, truncated,
      thumbnail: { width: WIDTH, height: HEIGHT, format: "image/svg+xml", geometryOnly: true },
    },
    svg,
  };
}
