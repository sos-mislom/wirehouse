import crypto from "node:crypto";
import {
  equipmentZoneInput,
  engineeringSystemInput,
} from "../../../../packages/contracts/src/equipment-hierarchy.ts";
import { parseDto } from "../http/body.js";
import { contextCan, canSeeProperty } from "./context-access.js";
import { announcementUnitBuilding } from "./announcements.js";

const fail = (message, status = 400, code = "EQUIPMENT_CONTEXT_INVALID") =>
  Object.assign(new Error(message), { status, code });
export function hierarchyCan(db, actor, record, permission = "workspace.read") {
  return Boolean(
    actor.role !== "tenant" &&
    contextCan(
      db,
      actor,
      permission,
      record.unitId ? "units" : "properties",
      record.unitId ?? record.propertyId,
    ),
  );
}
export function equipmentHierarchy(db, actor, propertyId = null) {
  if (actor.role === "tenant") throw fail("Нет доступа к оборудованию", 403);
  if (propertyId && !canSeeProperty(db, actor, propertyId))
    throw fail("Нет доступа к объекту", 403);
  return {
    zones: db.data.equipment_zones.filter(
      (r) =>
        (!propertyId || r.propertyId === propertyId) &&
        hierarchyCan(db, actor, r),
    ),
    systems: db.data.engineering_systems.filter(
      (r) =>
        (!propertyId || r.propertyId === propertyId) &&
        hierarchyCan(db, actor, r),
    ),
    buildings: db.data.buildings
      .filter(
        (r) =>
          (!propertyId || r.propertyId === propertyId) &&
          canSeeProperty(db, actor, r.propertyId),
      )
      .map(({ id, propertyId, name }) => ({ id, propertyId, name })),
  };
}
export function saveHierarchy(db, actor, kind, id, input) {
  const collection =
      kind === "zones" ? "equipment_zones" : "engineering_systems",
    body = parseDto(
      kind === "zones" ? equipmentZoneInput : engineeringSystemInput,
      input,
    ),
    old = id ? db.getById(collection, id) : null;
  const before = old ? structuredClone(old) : null;
  if (id && !old) throw fail("Запись не найдена", 404);
  if (
    !["admin", "manager"].includes(actor.role) ||
    !hierarchyCan(db, actor, body, "equipment.write")
  )
    throw fail("Нет права изменять систему или зону", 403);
  if (
    old &&
    (!hierarchyCan(db, actor, old, "equipment.write") ||
      old.propertyId !== body.propertyId)
  )
    throw fail("Нельзя переносить запись между объектами", 403);
  if (old && body.updatedAt !== old.updatedAt)
    throw fail("Запись изменена. Обновите карточку.", 409, "EQUIPMENT_STALE");
  db.requireProperty(body.propertyId);
  const record = {
    id: old?.id ?? crypto.randomUUID(),
    propertyId: body.propertyId,
    name: body.name,
    description: body.description,
    active: body.active,
    createdBy: old?.createdBy ?? actor.id,
    createdAt: old?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (kind === "zones") {
    const building = body.buildingId
      ? db.getById("buildings", body.buildingId)
      : null;
    if (body.buildingId && building?.propertyId !== body.propertyId)
      throw fail("Строение не относится к объекту");
    record.buildingId = building?.id ?? null;
    if (
      old &&
      old.buildingId !== record.buildingId &&
      (db.data.engineering_systems.some((s) => s.zoneId === id) ||
        db.data.equipment.some((e) => e.zoneId === id))
    )
      throw fail(
        "Зона используется системами или оборудованием. Её строение изменить нельзя.",
        409,
      );
    if (
      !record.active &&
      (db.data.engineering_systems.some((s) => s.zoneId === id && s.active) ||
        db.data.equipment.some(
          (e) => e.zoneId === id && e.status !== "retired",
        ))
    )
      throw fail(
        "Сначала выключите системы и спишите оборудование этой зоны",
        409,
      );
  } else {
    const unit = body.unitId ? db.getById("units", body.unitId) : null,
      zone = body.zoneId ? db.getById("equipment_zones", body.zoneId) : null;
    if (
      (body.unitId && unit?.property_id !== body.propertyId) ||
      (body.zoneId && (!zone?.active || zone.propertyId !== body.propertyId))
    )
      throw fail("Место установки недоступно на объекте");
    record.unitId = unit?.id ?? null;
    record.zoneId = zone?.id ?? null;
    if (
      old &&
      (old.unitId !== record.unitId || old.zoneId !== record.zoneId) &&
      db.data.equipment.some((e) => e.systemId === id)
    )
      throw fail(
        "В системе есть оборудование. Место установки изменить нельзя.",
        409,
      );
    if (
      !record.active &&
      db.data.equipment.some((e) => e.systemId === id && e.status !== "retired")
    )
      throw fail(
        "Сначала спишите или перенесите действующее оборудование системы",
        409,
      );
  }
  return db.transaction(() => {
    if (old) Object.assign(old, record);
    else db.data[collection].push(record);
    db.audit(
      actor,
      old ? "equipment_location_updated" : "equipment_location_created",
      kind === "zones" ? "equipment_zone" : "engineering_system",
      record.id,
      { before, after: record },
    );
    return record;
  });
}
export function resolveEquipmentLocation(db, actor, input, existing = null) {
  let unitId = input.unitId || null,
    zoneId = input.zoneId || null,
    systemId = input.systemId || null;
  if (systemId) {
    const system = db.getById("engineering_systems", systemId);
    if (
      !system ||
      system.propertyId !== input.propertyId ||
      (!system.active && existing?.systemId !== system.id)
    )
      throw fail("Система недоступна на выбранном объекте");
    if (
      (unitId && unitId !== system.unitId) ||
      (zoneId && zoneId !== system.zoneId)
    )
      throw fail("Оборудование и система должны находиться в одном месте");
    unitId = system.unitId;
    zoneId = system.zoneId;
  }
  if (Boolean(unitId) === Boolean(zoneId))
    throw fail("Выберите помещение или зону установки");
  if (unitId) {
    const unit = db.getById("units", unitId);
    if (unit?.property_id !== input.propertyId)
      throw fail("Помещение другого объекта");
  }
  if (zoneId) {
    const zone = db.getById("equipment_zones", zoneId);
    if (
      !zone ||
      zone.propertyId !== input.propertyId ||
      (!zone.active && existing?.zoneId !== zoneId)
    )
      throw fail("Зона недоступна на объекте");
  }
  if (
    !hierarchyCan(
      db,
      actor,
      { propertyId: input.propertyId, unitId },
      "equipment.write",
    )
  )
    throw fail("Нет права изменять оборудование в этом месте", 403);
  return { unitId, zoneId, systemId };
}
export function equipmentCoversUnit(db, equipment, unit) {
  if (!equipment || equipment.propertyId !== unit.property_id) return false;
  if (equipment.unitId) return equipment.unitId === unit.id;
  const zone =
    equipment.zoneId && db.getById("equipment_zones", equipment.zoneId);
  return Boolean(
    zone &&
    (!zone.buildingId ||
      zone.buildingId === announcementUnitBuilding(db, unit)),
  );
}
