import crypto from "node:crypto";
import { z } from "zod";
import {
  ticketTypeInput,
  legacyTicketCategories,
} from "../../../../packages/contracts/src/ticket-catalog.ts";
import { contextCan, requireContext } from "./context-access.js";
import { businessError, requiredRecord } from "./accounting.js";
import { parseDto } from "../http/body.js";
import { nextVersionTime } from "./version-time.js";
import { checklistTemplatesByCategory } from "../database/constants.js";

export const ticketTypeTitles = {
  gates_ramps: "Ворота и рампы",
  electrical: "Электрика",
  plumbing: "Водоснабжение",
  heating: "Отопление",
  security: "Охрана",
  territory: "Территория",
  loading_equipment: "Погрузочное оборудование",
  ventilation: "Вентиляция",
  maintenance: "Техническое обслуживание",
  billing: "Расчёты",
  access: "Доступ",
  damage: "Повреждения",
  cleaning: "Уборка",
  other: "Другое",
};
export function defaultSlaPolicy() {
  return {
    calendar: "24x7",
    reactionMinutes: { urgent: 15, high: 60, medium: 240, low: 480 },
    completionMinutes: { urgent: 240, high: 720, medium: 2880, low: 5760 },
    pauseStates: ["paused", "awaiting_approval", "awaiting_acceptance"],
    escalateReaction: true,
    escalateCompletion: true,
  };
}
// Public deterministic identity only. MD5 here is not a credential or grant.
export const defaultTicketTypeId = (propertyId, category) =>
  `ticket-type-${crypto.createHash("md5").update(`${propertyId}:${category}`).digest("hex")}`;

// Older installations already materialized the built-in electrical type. Apply
// the new default to fresh work only; a saved administrator policy wins.
const legacyElectricalSteps = ["Обесточить участок", "Проверить щит/автомат",
  "Устранить неисправность", "Проверить нагрузку", "Фото результата"];
function effectiveTicketType(row) {
  if (row.baseCategory === "electrical" && row.isDefault && row.version === 1 &&
      row.id === defaultTicketTypeId(row.propertyId, "electrical") &&
      row.requireBeforePhoto && row.requireAfterPhoto &&
      JSON.stringify(row.checklist) === JSON.stringify(legacyElectricalSteps))
    return { ...row, requireBeforePhoto: false, requireAfterPhoto: false, checklist: [] };
  return row;
}

function defaultTicketTypes(db, propertyId) {
  const property = requiredRecord(db, "properties", propertyId);
  const rows = [];
  for (const category of legacyTicketCategories) {
    const rule = db.data.dispatch_rules.find(
      (row) =>
        row.active &&
        row.propertyId === propertyId &&
        row.category === category,
    );
    rows.push({
      id: defaultTicketTypeId(propertyId, category),
      propertyId,
      title: ticketTypeTitles[category],
      baseCategory: category,
      active: true,
      isDefault: true,
      teamId: rule?.teamId ?? null,
      reviewerId: rule?.reviewerId ?? null,
      paid: false,
      requireBeforePhoto: !["billing", "other", "electrical"].includes(category),
      requireAfterPhoto: !["billing", "other", "electrical"].includes(category),
      requireInitialPhoto: false,
      requiredFields: [],
      checklist: [...(checklistTemplatesByCategory[category] ?? [])],
      fields: [],
      sla: defaultSlaPolicy(),
      version: 1,
      createdAt: property.created_at,
      updatedAt: rule?.updatedAt ?? property.created_at,
    });
  }
  return rows.filter((row) => row.propertyId === propertyId);
}
export function ensureTicketTypes(db, propertyId) {
  const rows = db.data.ticket_types ?? (db.data.ticket_types = []);
  if (!rows.some((row) => row.propertyId === propertyId))
    rows.push(...defaultTicketTypes(db, propertyId));
  return rows.filter((row) => row.propertyId === propertyId);
}
export function ticketCatalogFor(
  db,
  actor,
  { propertyId = null, all = false } = {},
) {
  const managing = ["admin", "manager"].includes(actor.role);
  return db.data.properties
    .filter(
      (property) =>
        (!propertyId || property.id === propertyId) &&
        (!all || managing) &&
        (contextCan(
          db,
          actor,
          all ? "services.write" : "tickets.write",
          "properties",
          property.id,
        ) ||
          (!all &&
            db.data.units.some(
              (unit) =>
                unit.property_id === property.id &&
                contextCan(db, actor, "tickets.write", "units", unit.id),
            ))),
    )
    .flatMap((property) => {
      const existing = (db.data.ticket_types ?? []).filter(
        (row) => row.propertyId === property.id,
      );
      return existing.length ? existing : defaultTicketTypes(db, property.id);
    })
    .filter((row) => all || row.active)
    .map(effectiveTicketType);
}
function saveTicketTypeWithin(db, actor, id, input) {
  if (!["admin", "manager"].includes(actor.role))
    throw businessError("Типы заявок настраивает управляющий", 403);
  const body = parseDto(ticketTypeInput, input);
  requireContext(db, actor, "services.write", "properties", body.propertyId);
  const rows = ensureTicketTypes(db, body.propertyId),
    current = id ? requiredRecord(db, "ticket_types", id) : null;
  if (
    current &&
    (current.propertyId !== body.propertyId ||
      current.baseCategory !== body.baseCategory)
  )
    throw businessError("Объект и группа созданного типа не меняются", 409);
  if (current ? body.updatedAt !== current.updatedAt : body.updatedAt !== null)
    throw businessError(
      "Настройка уже изменилась. Обновите список",
      409,
      "VERSION_CONFLICT",
    );
  for (const field of body.fields) {
    const old = current?.fields.find((row) => row.key === field.key);
    if (old && old.type !== field.type)
      throw businessError(
        "Для другого типа данных создайте отдельное поле",
        409,
        "FIELD_TYPE_IMMUTABLE",
      );
  }
  if (body.teamId) {
    const team = requiredRecord(db, "service_teams", body.teamId);
    if (!team.active || team.propertyId !== body.propertyId)
      throw businessError("Служба недоступна на выбранном объекте", 409);
  }
  if (body.reviewerId) {
    const reviewer = requiredRecord(db, "users", body.reviewerId);
    if (
      !reviewer.is_active ||
      !["admin", "manager"].includes(reviewer.role) ||
      !contextCan(db, reviewer, "tickets.accept", "properties", body.propertyId)
    )
      throw businessError("Принимающий недоступен на выбранном объекте", 409);
  }
  const otherDefault = rows.find(
    (row) =>
      row.id !== id &&
      row.baseCategory === body.baseCategory &&
      row.active &&
      row.isDefault,
  );
  if (current?.isDefault && !body.isDefault && !otherDefault)
    throw businessError(
      "Сначала выберите другой основной тип для этой группы",
      409,
      "DEFAULT_TYPE_REQUIRED",
    );
  const { updatedAt, ...values } = body;
  const row = {
    ...structuredClone(values),
    id: id ?? crypto.randomUUID(),
    version: (current?.version ?? 0) + 1,
    createdAt: current?.createdAt ?? new Date().toISOString(),
    updatedAt: current
      ? nextVersionTime(current.updatedAt)
      : new Date().toISOString(),
  };
  if (body.isDefault && otherDefault) {
    otherDefault.isDefault = false;
    otherDefault.version++;
    otherDefault.updatedAt = nextVersionTime(otherDefault.updatedAt);
  }
  if (current) Object.assign(current, row);
  else db.data.ticket_types.push(row);
  if (row.isDefault) {
    const route = db.data.dispatch_rules.find(
      (rule) =>
        rule.propertyId === row.propertyId &&
        rule.category === row.baseCategory,
    );
    if (row.teamId && row.reviewerId) {
      const values = {
        propertyId: row.propertyId,
        category: row.baseCategory,
        teamId: row.teamId,
        reviewerId: row.reviewerId,
        active: row.active,
        updatedAt: route ? nextVersionTime(route.updatedAt) : row.updatedAt,
      };
      if (route) Object.assign(route, values);
      else
        db.data.dispatch_rules.push({
          ...values,
          id: crypto.randomUUID(),
          createdAt: row.createdAt,
        });
    } else if (route) {
      route.active = false;
      route.updatedAt = nextVersionTime(route.updatedAt);
    }
  }
  db.audit(actor, "ticket_type_changed", "ticket_types", row.id, {
    version: row.version,
    propertyId: row.propertyId,
  });
  return structuredClone(row);
}
export function saveTicketType(db, actor, id, input) {
  return db.transaction(() => saveTicketTypeWithin(db, actor, id, input));
}
export function validateCustomFields(definitions, values = {}) {
  if (!values || typeof values !== "object" || Array.isArray(values))
    throw businessError(
      "Дополнительные поля должны быть объектом",
      400,
      "CUSTOM_FIELDS_INVALID",
    );
  const byKey = new Map(definitions.map((field) => [field.key, field]));
  for (const key of Object.keys(values))
    if (
      !byKey.has(key) ||
      ["__proto__", "constructor", "prototype"].includes(key)
    )
      throw businessError(
        "Неизвестное дополнительное поле",
        400,
        "CUSTOM_FIELD_UNKNOWN",
      );
  const result = {};
  for (const definition of definitions) {
    const value = Object.hasOwn(values, definition.key)
      ? values[definition.key]
      : null;
    if (
      value === null ||
      value === undefined ||
      (typeof value === "string" && !value.trim())
    ) {
      if (definition.required)
        throw businessError(
          `Заполните поле «${definition.title}»`,
          400,
          "CUSTOM_FIELD_REQUIRED",
        );
      result[definition.key] = null;
      continue;
    }
    const valid =
      definition.type === "text"
        ? typeof value === "string" &&
          value.trim().length <= definition.maxLength
        : definition.type === "number"
          ? typeof value === "number" &&
            Number.isFinite(value) &&
            (definition.min === null || value >= definition.min) &&
            (definition.max === null || value <= definition.max)
          : definition.type === "date"
            ? z.iso.date().safeParse(value).success
            : definition.type === "boolean"
              ? typeof value === "boolean"
              : typeof value === "string" && definition.options.includes(value);
    if (!valid)
      throw businessError(
        `Проверьте поле «${definition.title}»`,
        400,
        "CUSTOM_FIELD_INVALID",
      );
    result[definition.key] = typeof value === "string" ? value.trim() : value;
  }
  return result;
}
export function validateTicketTypeValues(
  type,
  payload,
  { creation = true } = {},
) {
  const customFields = validateCustomFields(
    type.fields,
    payload.customFields ?? {},
  );
  for (const key of type.requiredFields) {
    if (!creation && key === "initialComment") continue;
    const value = payload[key];
    if (
      value === undefined ||
      value === null ||
      (typeof value === "string" && !value.trim())
    )
      throw businessError(
        `Заполните обязательные сведения типа «${type.title}»`,
        400,
        "TICKET_REQUIRED_FIELD",
      );
  }
  if (creation && type.requireInitialPhoto && !payload.initialPhotos?.length)
    throw businessError(
      "Прикрепите фотографию при создании заявки",
      400,
      "INITIAL_PHOTO_REQUIRED",
    );
  return customFields;
}
export function resolveNewTicketType(db, payload, options = {}) {
  const unit = requiredRecord(db, "units", payload.unitId),
    rows = ensureTicketTypes(db, unit.property_id);
  const type = payload.ticketTypeId
    ? rows.find((row) => row.id === payload.ticketTypeId)
    : rows.find(
        (row) =>
          row.baseCategory === payload.category && row.active && row.isDefault,
      );
  if (!type || !type.active || type.baseCategory !== payload.category)
    throw businessError(
      "Выберите доступный тип заявки",
      409,
      "TICKET_TYPE_UNAVAILABLE",
    );
  const customFields = validateTicketTypeValues(type, payload, options);
  const { active, isDefault, createdAt, updatedAt, ...snapshot } =
    structuredClone(effectiveTicketType(type));
  return { typeId: type.id, snapshot, customFields };
}
export function synchronizeTicketTypeDispatch(db, rule) {
  const type = ensureTicketTypes(db, rule.propertyId).find(
    (row) => row.baseCategory === rule.category && row.isDefault && row.active,
  );
  if (!type) return;
  Object.assign(type, effectiveTicketType(type));
  type.teamId = rule.active ? rule.teamId : null;
  type.reviewerId = rule.active ? rule.reviewerId : null;
  type.version++;
  type.updatedAt = nextVersionTime(type.updatedAt);
}
