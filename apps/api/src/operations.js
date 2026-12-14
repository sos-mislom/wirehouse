import { publicAuditEvent } from "./services/audit-privacy.js";
import {
  syncStaffAssignment,
  contextCan,
  canSeeProperty,
} from "./domain/context-access.js";
import crypto from "node:crypto";
import {
  isOpenTicket,
  requireDate,
  requireNumber,
} from "../../../packages/contracts/src/domain.js";
import { hashPassword } from "./auth.js";
import {validateMeterValue,meterConsumption} from "./domain/meter-specifications.js";
import { meterReadingBaseline } from "./domain/meter-baseline.js";
import { canReadAnnouncement, validateAnnouncementFilters } from './domain/announcements.js';
import {equipmentHierarchy,equipmentCoversUnit,resolveEquipmentLocation} from './domain/equipment-hierarchy.js';
import { serviceAnalytics, expenseAnalytics, workLogAnalytics, maintenancePlanService } from './domain/service-analytics.js';
import {
  permissionsFor,
  rolePermissions,
  hasPermission,
} from "../../../packages/contracts/src/permissions.ts";
import { nextOccurrence } from "./domain/maintenance.js";
import {
  ensureDefaultSitePlan,
  ensureDefaultBuildingPlan,
} from "./domain/default-floor-plans.js";
import {
  meterIntegration,
  meterRegistration,
  registerCreatedMeter,
} from "./domain/meter-registration.js";

const id = () => crypto.randomUUID();
const today = () => new Date().toISOString().slice(0, 10);
const now = () => new Date().toISOString();
export const specialties = [
  "plumber",
  "electrician",
  "technician",
  "builder",
  "cleaner",
  "contractor",
  "engineer",
  "dispatcher",
];
const text = (value, label, required = false) => {
  const result = String(value ?? "").trim();
  if ((required && !result) || result.length > 10000)
    throw new Error(`${label}: заполните поле (до 10000 символов)`);
  return result;
};
function photo(value) {
  const result = String(value ?? "");
  if (
    result &&
    !/^https:\/\//.test(result) &&
    !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(result)
  )
    throw new Error("Фото: используйте HTTPS или PNG, JPEG, WebP");
  if (result.length > 3 * 1024 * 1024)
    throw new Error("Фото: максимальный размер 2 МБ");
  return result;
}
export function publicUser(user) {
  return {
    id: user.id,
    fullName: user.full_name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    propertyId: user.property_id,
    tenantId: user.tenant_id,
    isActive: user.is_active === 1,
    specialty: user.specialty ?? "",
    lastLoginAt: user.last_login_at,
    permissions: permissionsFor(user),
  };
}
export function operationsScope(db, user) {
  return (propertyId) => canSeeProperty(db, user, propertyId);
}
function checkProperty(db, user, propertyId) {
  db.requireProperty(propertyId);
  if (!operationsScope(db, user)(propertyId))
    throw Object.assign(new Error("Нет доступа к объекту"), { status: 403 });
}
function checkUnit(db, user, unitId, propertyId) {
  const unit = db.requireUnit(unitId);
  checkProperty(db, user, unit.property_id);
  if (!contextCan(db, user, "workspace.read", "units", unit.id))
    throw Object.assign(new Error("Нет доступа к помещению"), { status: 403 });
  if (unit.property_id !== propertyId)
    throw new Error("Помещение относится к другому объекту");
  return unit;
}
function responsible(db, propertyId, userId) {
  if (!userId) return null;
  const user = db.getUserById(userId);
  if (
    !user ||
    !user.is_active ||
    user.role === "tenant" ||
    !contextCan(db, user, "workspace.read", "properties", propertyId)
  )
    throw new Error("Ответственный недоступен на этом объекте");
  return userId;
}
export function validateTicketLinks(db, user, payload, previous = null) {
  if (
    previous?.work_logs?.length &&
    payload.serviceId !== undefined &&
    payload.serviceId !== previous.service_id
  )
    throw new Error("Нельзя менять услугу после учёта работ");
  const unit = db.requireUnit(payload.unitId ?? previous?.unit_id);
  checkProperty(db, user, unit.property_id);
  const tenantId =
    payload.tenantId !== undefined ? payload.tenantId : previous?.tenant_id;
  if (
    tenantId &&
    !db.data.leases.some(
      (l) =>
        l.tenant_id === tenantId &&
        l.unit_id === unit.id &&
        l.stage !== "terminated",
    )
  )
    throw new Error("Арендатор не связан с этим помещением");
  if (payload.assignedTo) responsible(db, unit.property_id, payload.assignedTo);
  for (const [key, collection, storedKey] of [
    ["equipmentId", "equipment", "equipment_id"],
    ["serviceId", "service_catalog", "service_id"],
    ["leaseId", "leases", "lease_id"],
  ]) {
    const value =
      payload[key] !== undefined ? payload[key] : previous?.[storedKey];
    if (!value) continue;
    const record = db.data[collection].find((r) => r.id === value);
    if (
      !record ||
      (collection === "leases"
        ? record.unit_id !== unit.id ||
          (tenantId && record.tenant_id !== tenantId)
        : record.propertyId !== unit.property_id ||
          (collection==='equipment'?!equipmentCoversUnit(db,record,unit):(record.unitId && record.unitId !== unit.id)))
    )
      throw new Error("Связанная сущность не относится к помещению заявки");
  }
}
export function runMaintenance(db, date = today()) {
  const generated = [];
  db.transaction(() => {
    for (const plan of db.data.maintenance_plans) {
      if (!plan.active) continue;
      const horizon = new Date(`${date}T12:00:00Z`);
      horizon.setUTCDate(horizon.getUTCDate() + (plan.leadDays ?? 0));
      const until = horizon.toISOString().slice(0, 10);
      let limit = 365;
      while (
        plan.nextDate <= until &&
        (!plan.endDate || plan.nextDate <= plan.endDate) &&
        limit-- > 0
      ) {
        const occurrence = plan.nextDate;
        if (
          !db.data.tickets.some(
            (t) =>
              t.maintenance_plan_id === plan.id &&
              t.maintenance_date === occurrence,
          )
        ) {
          const team = plan.responsibleTeamId
            ? db.getById("service_teams", plan.responsibleTeamId)
            : null;
          const assigned = db.getUserById(plan.responsibleId);
          const assignedTo = assigned?.is_active &&
            (!team || (team.active && team.memberIds.includes(assigned.id)))
              ? assigned.id
              : null;
          const scope = [
            `Объем работы: ${new Intl.NumberFormat("ru-RU").format(plan.quantity ?? 1)}`,
            plan.normHours ? `Норматив: ${new Intl.NumberFormat("ru-RU").format(plan.normHours)} ч` : "",
            plan.qualification ? `Квалификация: ${plan.qualification}` : "",
            plan.materials ? `Материалы: ${plan.materials}` : "",
          ].filter(Boolean).join("\n");
          const ticket = db.createTicket({
            unitId: plan.unitId,
            createdBy: plan.createdBy,
            assignedTo: team ? null : assignedTo,
            category: "maintenance",
            priority: "medium",
            title: `ППР: ${plan.name} · ${occurrence}`,
            description: `${plan.instructions || plan.name}\n\n${scope}`,
            equipmentId: plan.equipmentId,
            maintenancePlanId: plan.id,
            // Catalog classification is separate from billing service_id:
            // assigning a paid catalog service must not reprice routine PPR.
            maintenanceServiceId: maintenancePlanService(db, plan.propertyId, plan.serviceId),
            slaDueAt: `${occurrence}T23:59:59.999Z`,
            checklistItems: plan.checklist.map((label) => ({
              id: id(),
              label,
              required: true,
              completed: false,
              completed_at: null,
              completed_by: null,
            })),
          });
          db.getById("tickets", ticket.id).maintenance_date = occurrence;
          // Pin the planned service when issuing the task. Later plan edits
          // must not move an already issued task into another service.
          if (team) {
            const workflow = db.data.ticket_workflows.find((w) => w.ticketId === ticket.id);
            workflow.teamId = team.id;
            if (assignedTo)
              db.updateTicket(ticket.id, { assignedTo, updatedBy: plan.createdBy });
          }
          generated.push(ticket.id);
        }
        plan.nextDate = nextOccurrence(plan, occurrence);
      }
      if (plan.endDate && plan.nextDate > plan.endDate) plan.active = false;
    }
  });
  return generated;
}
export function updateUser(db, actor, userId, body) {
  const user = db.getUserById(userId);
  if (!user)
    throw Object.assign(new Error("Пользователь не найден"), { status: 404 });
  if (
    actor.role !== "admin" &&
    !(
      actor.role === "manager" &&
      user.role === "worker" &&
      operationsScope(db, actor)(user.property_id)
    )
  )
    throw Object.assign(new Error("Нет доступа к пользователю"), {
      status: 403,
    });
  if (
    actor.role !== "admin" &&
    !contextCan(db, actor, "users.manage", "properties", user.property_id)
  )
    throw Object.assign(
      new Error("Нет права управлять пользователями объекта"),
      { status: 403 },
    );
  const role = body.role ?? user.role;
  if (role !== user.role && !hasPermission(actor, "permissions.manage"))
    throw Object.assign(new Error("Нет права изменять роль"), { status: 403 });
  if (
    !["admin", "manager", "worker", "tenant"].includes(role) ||
    (user.role === "tenant" && role !== "tenant") ||
    (user.role !== "tenant" && role === "tenant")
  )
    throw new Error("Нельзя изменить тип учётной записи арендатора");
  if (actor.role !== "admin" && role !== "worker")
    throw Object.assign(new Error("Недостаточно прав для назначения роли"), {
      status: 403,
    });
  const propertyId =
    role === "admin" || role === "tenant"
      ? null
      : (body.propertyId ?? user.property_id);
  if (propertyId) checkProperty(db, actor, propertyId);
  if (propertyId && actor.role === "manager" && !contextCan(db, actor, "users.manage", "properties", propertyId))
    throw Object.assign(new Error("Нет права управлять пользователями объекта"), { status: 403 });
  if (role !== "admin" && role !== "tenant" && !propertyId)
    throw new Error("Выберите объект");
  const active =
    body.isActive === undefined ? user.is_active === 1 : body.isActive === true;
  if (actor.id === user.id && (!active || role !== user.role))
    throw new Error("Нельзя заблокировать себя или изменить собственную роль");
  if (
    user.role === "admin" &&
    user.is_active &&
    (!active || role !== "admin") &&
    db.data.users.filter((u) => u.role === "admin" && u.is_active).length <= 1
  )
    throw new Error("Должен оставаться активный администратор");
  const email = text(
    body.email ?? user.email,
    "Email",
    role !== "tenant",
  ).toLowerCase();
  if (
    email &&
    (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      db.data.users.some(
        (u) => u.id !== userId && u.email?.toLowerCase() === email,
      ))
  )
    throw new Error("Email некорректен или уже используется");
  const phone = text(body.phone ?? user.phone, "Телефон");
  if (phone && db.data.users.some((u) => u.id !== userId && u.phone === phone))
    throw new Error("Телефон уже используется");
  const specialty = body.specialty ?? user.specialty ?? "";
  if (specialty && !specialties.includes(specialty))
    throw new Error("Неизвестная специализация");
  if (body.password && String(body.password).length < 10)
    throw new Error("Пароль должен содержать не менее 10 символов");
  if (body.permissions !== undefined) {
    if (!hasPermission(actor, "permissions.manage"))
      throw Object.assign(new Error("Нет права назначать доступ"), {
        status: 403,
      });
    if (actor.id === user.id)
      throw new Error("Собственные права изменяет другой администратор");
    if (body.permissions.some((p) => !rolePermissions[role].includes(p)))
      throw new Error("Право недоступно для этого типа учётной записи");
    if (
      role === "admin" &&
      (!body.permissions.includes("permissions.manage") ||
        !body.permissions.includes("users.manage"))
    )
      throw new Error("Администратор должен сохранять управление доступом");
  }
  return db.transaction(() => {
    const record = db.getById("users", userId);
    Object.assign(record, {
      full_name: text(body.fullName ?? user.full_name, "Имя", true),
      email: email || null,
      phone: phone || null,
      role,
      property_id: propertyId,
      is_active: active ? 1 : 0,
      specialty,
    });
    syncStaffAssignment(db, record);
    if (body.password) record.password_hash = hashPassword(body.password);
    if (body.permissions !== undefined) record.permissions = body.permissions;
    else if (role !== user.role) record.permissions = null;
    db.audit(actor, "user_updated", "user", userId, {
      before: publicUser(user),
      after: publicUser(record),
      passwordChanged: Boolean(body.password),
    });
    return publicUser(record);
  });
}
const collections = {
  floorplans: "floor_plans",
  equipment: "equipment",
  services: "service_catalog",
  plans: "maintenance_plans",
  meters: "meters",
  news: "announcements",
  expenses: "operating_expenses",
};
export function saveOperation(db, user, kind, recordId, body) {
  if (!["admin", "manager"].includes(user.role))
    throw Object.assign(new Error("Недостаточно прав"), { status: 403 });
  const collection = collections[kind];
  if (!collection) throw new Error("Неизвестный раздел");
  const existing = recordId
    ? structuredClone(db.getById(collection, recordId))
    : null;
  if (recordId && !existing)
    throw Object.assign(new Error("Запись не найдена"), { status: 404 });
  if (existing) checkProperty(db, user, existing.propertyId);
  if (existing && body.updatedAt && body.updatedAt !== existing.updatedAt)
    throw Object.assign(
      new Error("Запись уже изменена другим пользователем. Обновите страницу."),
      { status: 409 },
    );
  const input = { ...existing, ...body };
  const propertyId = input.propertyId;
  checkProperty(db, user, propertyId);
  const permission = {
    equipment: "equipment.write",
    plans: "maintenance.write",
    services: "services.write",
    meters: "meters.write",
    news: "news.write",
    expenses: "expenses.write",
    floorplans: "plans.write",
  }[kind];
  if (
    !contextCan(
      db,
      user,
      permission,
      input.unitId ? "units" : "properties",
      input.unitId ?? propertyId,
    )
  )
    throw Object.assign(
      new Error("Нет права изменять запись в этом контексте"),
      { status: 403 },
    );
  if (
    existing &&
    !contextCan(
      db,
      user,
      permission,
      existing.unitId ? "units" : "properties",
      existing.unitId ?? existing.propertyId,
    )
  )
    throw Object.assign(new Error("Нет доступа к исходной записи"), {
      status: 403,
    });
  if (existing && propertyId !== existing.propertyId)
    throw new Error("Перенос записи между объектами не поддерживается");
  const record = {
    id: existing?.id ?? id(),
    propertyId,
    name: text(input.name, "Название", true),
    createdBy: existing?.createdBy ?? user.id,
    createdAt: existing?.createdAt ?? now(),
    updatedAt: now(),
  };
  if (["equipment", "plans"].includes(kind)) {
    if(kind==='equipment')Object.assign(record,resolveEquipmentLocation(db,user,input,existing));
    else {checkUnit(db, user, input.unitId, propertyId);record.unitId = input.unitId;}
    record.responsibleId = responsible(db, propertyId, input.responsibleId);
  }
  if (kind === "floorplans") {
    if (existing && input.version !== existing.version)
      throw Object.assign(
        new Error("План изменён другим пользователем. Обновите страницу."),
        { status: 409 },
      );
    const floor = input.floorId ? db.getById("floors", input.floorId) : null;
    if (input.floorId && floor?.propertyId !== propertyId)
      throw new Error("Этаж другого объекта");
    const kind =
      input.kind ?? (floor ? "floor" : input.buildingId ? "building" : "site");
    if (kind === "floor" && !floor) throw new Error("Выберите этаж");
    const floorBuildingId = floor
      ? db.getById("entrances", floor.entranceId)?.buildingId
      : null;
    if (floor && input.buildingId && input.buildingId !== floorBuildingId)
      throw new Error("Этаж другого корпуса");
    const buildingId = floorBuildingId ?? input.buildingId ?? null;
    if (
      buildingId &&
      db.getById("buildings", buildingId)?.propertyId !== propertyId
    )
      throw new Error("Корпус другого объекта");
    if (kind === "building" && (!buildingId || floor))
      throw new Error("Выберите корпус без этажа");
    if (kind === "site" && (buildingId || floor))
      throw new Error("Генплан не привязывается к корпусу или этажу");
    if (!["site", "building", "floor"].includes(kind))
      throw new Error("Некорректный вид плана");
    const unitInBuilding = (unit) => {
      if (!buildingId) return true;
      const unitFloor = db.getById("floors", unit.floor_id);
      return (
        db.getById("entrances", unitFloor?.entranceId)?.buildingId ===
        buildingId
      );
    };
    const geometry = input.geometry ?? [];
    const identities = new Set();
    for (const shape of geometry) {
      if (identities.has(shape.id))
        throw new Error("Повторный идентификатор контура");
      identities.add(shape.id);
      if (
        (shape.type === "polygon" && shape.points.length < 3) ||
        (shape.type === "polyline" && shape.points.length < 2)
      )
        throw new Error("Недостаточно точек контура");
      if (shape.unitId) {
        const unit = checkUnit(db, user, shape.unitId, propertyId);
        if (floor && unit.floor_id !== floor.id)
          throw new Error("Помещение другого этажа");
        if (!unitInBuilding(unit)) throw new Error("Помещение другого корпуса");
      }
      if (shape.equipmentId) {
        const equipment = db.getById("equipment", shape.equipmentId);
        if (
          !equipment ||
          equipment.propertyId !== propertyId ||
          (shape.unitId && !equipmentCoversUnit(db,equipment,db.requireUnit(shape.unitId))) ||
          (floor && (!equipment.unitId||db.requireUnit(equipment.unitId).floor_id !== floor.id)) ||
          (equipment.unitId?!unitInBuilding(db.requireUnit(equipment.unitId)):(buildingId&&db.getById('equipment_zones',equipment.zoneId)?.buildingId!==buildingId))
        )
          throw new Error("Оборудование недоступно на плане");
      }
    }
    Object.assign(record, {
      floorId: floor?.id ?? null,
      buildingId,
      kind,
      isDefault: false,
      geometry,
      layers: [...new Set(geometry.map((s) => s.layer))],
      sourceName: input.sourceName ?? "",
      version: (existing?.version ?? 0) + 1,
    });
    const markers = Array.isArray(input.markers) ? input.markers : [];
    if (markers.length > 2000) throw new Error("Слишком много меток");
    const unique = new Set();
    record.markers = markers.map((m) => {
      const markerUnit = checkUnit(db, user, m.unitId, propertyId);
      if (floor && markerUnit.floor_id !== floor.id)
        throw new Error("Метка другого этажа");
      if (!unitInBuilding(markerUnit)) throw new Error("Метка другого корпуса");
      if (unique.has(m.unitId)) throw new Error("Повторная метка помещения");
      unique.add(m.unitId);
      return {
        unitId: m.unitId,
        x: requireNumber(m.x, "X", 0, 100),
        y: requireNumber(m.y, "Y", 0, 100),
      };
    });
    record.image = photo(input.image);
    if (!record.image && !geometry.length)
      throw new Error("Добавьте подложку или геометрию плана");
  }
  if (kind === "equipment") {
    Object.assign(record, {
      type: text(input.type, "Тип", true),
      serialNumber: text(input.serialNumber, "Серийный номер"),
      specifications: text(input.specifications, "Характеристики"),
      warrantyUntil: input.warrantyUntil
        ? requireDate(input.warrantyUntil, "Гарантия")
        : null,
      cost: requireNumber(input.cost ?? 0, "Стоимость"),
      photoUrl: photo(input.photoUrl),
      status: input.status ?? "active",
    });
    if (!["active", "maintenance", "retired"].includes(record.status))
      throw new Error("Некорректный статус оборудования");
    if (
      existing &&
      (existing.unitId !== record.unitId || (existing.zoneId??null)!==record.zoneId) &&
      (db.data.maintenance_plans.some((p) => p.equipmentId === record.id) ||
        db.data.tickets.some((t) => t.equipment_id === record.id))
    )
      throw new Error(
        "Оборудование связано с заявками или ППР: измените привязки перед переносом",
      );
  }
  if (kind === "services") {
    Object.assign(record, {
      ...serviceAnalytics(db, propertyId, record.id, input, existing),
      paid: input.paid === true,
      hourlyRate: requireNumber(input.hourlyRate ?? 0, "Тариф"),
      basePrice: requireNumber(input.basePrice ?? 0, "Базовая стоимость"),
      description: text(input.description, "Описание"),
      specialty: input.specialty || "",
      active: input.active !== false,
    });
    if (record.specialty && !specialties.includes(record.specialty))
      throw new Error("Неизвестная специализация");
  }
  if (kind === "plans") {
    record.serviceId = maintenancePlanService(db, propertyId, input.serviceId);
    record.importKey = existing?.importKey ?? null;
    const team = input.responsibleTeamId
      ? db.getById("service_teams", input.responsibleTeamId)
      : null;
    if (input.responsibleTeamId && (!team || team.propertyId !== propertyId ||
      (!team.active && existing?.responsibleTeamId !== team.id)))
      throw new Error("Ответственная служба недоступна на объекте");
    if (team && record.responsibleId && !team.memberIds.includes(record.responsibleId))
      throw new Error("Ответственный сотрудник не входит в выбранную службу");
    const planYear = input.planYear ?? Number(input.nextDate.slice(0, 4));
    if (!Number.isInteger(planYear) || planYear < 1900 || planYear > 9999)
      throw new Error("Год плана: от 1900 до 9999");
    const selectedYear = body.planYear !== undefined &&
      (!existing || body.planYear !== existing.planYear);
    const changedAnnualDate = existing && body.planYear !== undefined &&
      body.nextDate !== undefined && body.nextDate !== existing.nextDate;
    if ((selectedYear || changedAnnualDate) &&
      Number(input.nextDate.slice(0, 4)) !== planYear)
      throw new Error("Следующее выполнение должно относиться к году плана");
    Object.assign(record, {
      planYear,
      quantity: requireNumber(input.quantity ?? 1, "Количество / объем", Number.MIN_VALUE, 1000000000),
      responsibleTeamId: team?.id ?? null,
      normHours: requireNumber(input.normHours ?? 0, "Норматив времени", 0, 1000000),
      materials: text(input.materials, "Материалы / спецификация"),
      qualification: text(input.qualification, "Квалификация"),
    });
    const template = input.templateId
      ? db.getById("maintenance_templates", input.templateId)
      : null;
    if (input.templateId && template?.propertyId !== propertyId)
      throw new Error("Регламент другого объекта");
    if (
      template &&
      input.templateVersion !== template.version &&
      !(
        existing?.templateId === template.id &&
        existing.templateVersion === input.templateVersion
      )
    )
      throw Object.assign(
        new Error("Версия регламента изменилась. Выберите регламент повторно."),
        { status: 409 },
      );
    const recurrence = input.recurrence;
    const intervalCount = requireNumber(
      input.intervalCount,
      "Интервал",
      1,
      3660,
    );
    if (
      !Number.isInteger(intervalCount) ||
      !["days", "weeks", "months", "years"].includes(recurrence)
    )
      throw new Error("Некорректное расписание");
    const endDate = input.endDate
      ? requireDate(input.endDate, "Окончание графика")
      : selectedYear ? `${planYear}-12-31` : null;
    if ((selectedYear || changedAnnualDate) && endDate &&
      Number(endDate.slice(0, 4)) !== planYear)
      throw new Error("Окончание графика должно относиться к году плана");
    if (endDate && endDate < input.nextDate && input.active !== false)
      throw new Error("Окончание графика раньше следующей работы");
    Object.assign(record, {
      templateId: template?.id ?? null,
      templateVersion: template ? input.templateVersion : null,
      recurrence,
      intervalCount,
      anchorDay:
        existing && existing.nextDate === input.nextDate
          ? existing.anchorDay
          : Number(input.nextDate.slice(8, 10)),
      leadDays: input.leadDays ?? 0,
      endDate,
    });
    const equipment = input.equipmentId
      ? db.getById("equipment", input.equipmentId)
      : null;
    if (
      input.equipmentId &&
      (!equipment ||
        !equipmentCoversUnit(db,equipment,db.requireUnit(record.unitId)) ||
        equipment.status === "retired")
    )
      throw new Error("Оборудование недоступно в помещении");
    const checklist = (
      Array.isArray(input.checklist)
        ? input.checklist
        : String(input.checklist ?? "").split("\n")
    )
      .map((v) => text(v, "Пункт чек-листа"))
      .filter(Boolean);
    if (!checklist.length || checklist.length > 100)
      throw new Error("Добавьте от 1 до 100 пунктов чек-листа");
    Object.assign(record, {
      equipmentId: equipment?.id ?? null,
      nextDate: requireDate(input.nextDate, "Дата ППР"),
      checklist,
      instructions: text(input.instructions, "Инструкция"),
      active: input.active !== false,
    });
  }
  if (kind === "meters") {
    if (existing && input.accountId)
      throw new Error(
        "Лицевой счёт для регистрации задаётся при добавлении прибора",
      );
    const scope = input.scope ?? "individual";
    if (!["individual", "common"].includes(scope))
      throw new Error("Некорректный тип счётчика");
    if (input.unitId) checkUnit(db, user, input.unitId, propertyId);
    if (scope === "individual" && !input.unitId)
      throw new Error("У индивидуального счётчика должно быть помещение");
    if (!["electricity", "water", "heating"].includes(input.resource))
      throw new Error("Неизвестный ресурс");
    if (
      existing &&
      db.data.resource_readings.some((r) => r.meterId === record.id) &&
      (input.unitId !== existing.unitId ||
        scope !== existing.scope ||
        input.resource !== existing.resource)
    )
      throw new Error("Нельзя менять ресурс и привязку счётчика с показаниями");
    Object.assign(record, {
      unitId: input.unitId || null,
      scope,
      resource: input.resource,
      serialNumber: text(input.serialNumber, "Номер"),
      tariff: requireNumber(input.tariff, "Тариф"),
      initialValue: requireNumber(
        input.initialValue ?? 0,
        "Начальное показание",
      ),
      responsibleId: responsible(db, propertyId, input.responsibleId),
      active: input.active !== false,
    });
    if (
      existing &&
      db.data.resource_readings.some((r) => r.meterId === record.id) &&
      record.initialValue !== existing.initialValue
    )
      throw new Error("Начальное показание уже использовано");
    const coefficient=requireNumber(input.coefficient??1,"Коэффициент",Number.MIN_VALUE,1000000);
    const meterLinks=existing?db.data.external_links.filter((l)=>l.entityType==="meters"&&l.localId===existing.id):[];
    if(existing&&coefficient!==(existing.coefficient??1)&&meterLinks.length&&!meterLinks.some((l)=>l.sourceId===user.accountingSourceId&&l.syncMode!=="reference"))throw Object.assign(new Error("Коэффициент связанного прибора изменяют в 1С"),{status:409,code:"METER_NATIVE_SPECIFICATION_REQUIRED"});
    const digits=input.digits??12,decimalPlaces=input.decimalPlaces??10;
    if(!Number.isInteger(digits)||digits<1||digits>12||!Number.isInteger(decimalPlaces)||decimalPlaces<0||decimalPlaces>10)throw new Error("Проверьте разрядность и число знаков после запятой");
    Object.assign(record,{coefficient,digits,decimalPlaces,commissionedOn:input.commissionedOn?requireDate(input.commissionedOn,"Дата ввода"):null,maxConsumption:input.maxConsumption==null?null:requireNumber(input.maxConsumption,"Порог расхода",Number.MIN_VALUE,1e12)});
    validateMeterValue(record,record.initialValue);
    const earliestReading=db.data.resource_readings.filter((r)=>r.meterId===record.id).sort((a,b)=>a.period.localeCompare(b.period))[0];
    if(record.commissionedOn&&earliestReading&&record.commissionedOn.slice(0,7)>earliestReading.period)throw new Error("Дата ввода не может быть позже первого принятого показания");
    if (
      existing &&
      meterRegistration(db, record.id) &&
      (record.unitId !== existing.unitId ||
        record.resource !== existing.resource ||
        record.scope !== existing.scope ||
        record.initialValue !== existing.initialValue)
    )
      throw new Error(
        "Для зарегистрированного прибора начальное показание, ресурс и помещение неизменяемы",
      );
  }
  if (kind === "news") {
    Object.assign(record, {
      content: text(input.content, "Текст", true),
      tone: input.tone ?? "info",
      audience: input.audience ?? "all",
      published: input.published !== false,
      expiresAt: input.expiresAt
        ? requireDate(input.expiresAt, "Срок публикации")
        : null,
      filters: validateAnnouncementFilters(db,user,propertyId,input.filters),
      recipientIds: existing?.recipientIds ?? null,
      publicationRevision: existing?.publicationRevision ?? 0,
      publishedAt: existing?.publishedAt ?? null,
    });
    if (
      !["info", "warning", "critical", "success"].includes(record.tone) ||
      !["all", "staff", "tenants"].includes(record.audience)
    )
      throw new Error("Некорректная аудитория или важность");
  }
  if (kind === "expenses")
    Object.assign(record, {
      ...expenseAnalytics(db, propertyId, input),
      amount: requireNumber(input.amount, "Сумма", 0.01),
      date: requireDate(input.date, "Дата"),
      category: text(input.category || "Эксплуатация", "Категория"),
    });
  return db.transaction(() => {
    if (existing) Object.assign(db.getById(collection, record.id), record);
    else db.data[collection].push(record);
    if (kind === "meters" && !existing && input.accountId)
      registerCreatedMeter(db, user, record, input.accountId);
    if (kind === "floorplans" && existing) {
      const oldKind = existing.floorId
        ? "floor"
        : existing.buildingId
          ? "building"
          : (existing.kind ?? "site");
      const changedScope =
        oldKind !== record.kind ||
        (existing.buildingId ?? null) !== record.buildingId ||
        (existing.floorId ?? null) !== record.floorId;
      if (changedScope && oldKind === "site")
        ensureDefaultSitePlan(db, propertyId);
      if (changedScope && oldKind === "building")
        ensureDefaultBuildingPlan(
          db,
          db.getById("buildings", existing.buildingId),
        );
    }
    db.audit(user, existing ? "updated" : "created", kind, record.id, {
      before: existing,
      after: record,
    });
    return kind === "meters" ? meterIntegration(db, record) : record;
  });
}
export function postAcceptedReading(db, user, submissionId) {
  const submission = db.getById("reading_submissions", submissionId);
  if (!submission || submission.status !== "accepted")
    throw new Error("Показание еще не принято");
  const meterId = submission.meterId,
    periodRecord = db.getById("reading_periods", submission.periodId);
  const body = {
    value: submission.value,
    period: periodRecord.startsOn.slice(0, 7),
    submissionId,
  };
  const accepted = db.data.reading_submissions.find(
    (r) =>
      r.id === body.submissionId &&
      r.status === "accepted" &&
      r.meterId === meterId &&
      r.value === body.value,
  );
  if (!accepted)
    throw Object.assign(
      new Error("Передайте показание на проверку через период ввода"),
      { status: 409 },
    );
  const meter = db.getById("meters", meterId);
  if (!meter || !meter.active)
    throw new Error("Счётчик не найден или выключен");
  checkProperty(db, user, meter.propertyId);
  if (
    !["admin", "manager"].includes(user.role) &&
    !(user.role === "worker" && meter.responsibleId === user.id)
  )
    throw Object.assign(new Error("Нет прав на ввод показаний"), {
      status: 403,
    });
  const period = text(body.period, "Период", true);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) || period > today().slice(0, 7))
    throw new Error("Укажите текущий или прошедший месяц");
  const baseline = meterReadingBaseline(db, meter);
  if (baseline.period >= period)
    throw new Error("Показание этого или более позднего периода уже внесено");
  const previous = baseline.value;
  const value = requireNumber(body.value, "Показание", previous);
  const consumption = meterConsumption(meter,value,previous);
  const accountingMaster = Boolean(submission.sourceId);
  const total = accountingMaster
    ? 0
    : Math.round(consumption * meter.tariff * 100) / 100;
  const periodEnd = new Date(
    Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0),
  )
    .toISOString()
    .slice(0, 10);
  const eligible = db.data.leases.filter(
    (l) =>
      ["signed", "active", "prolongation"].includes(l.stage) &&
      l.start_date <= periodEnd &&
      l.end_date >= `${period}-01` &&
      db.getUnitById(l.unit_id)?.property_id === meter.propertyId &&
      (meter.scope === "common" || l.unit_id === meter.unitId),
  );
  // A tenant occupying a unit for part of the month pays only its share of area-days.
  const weights = eligible.map((l) => ({
    lease: l,
    weight:
      db.getUnitById(l.unit_id).area *
      (1 +
        (Date.parse(l.end_date < periodEnd ? l.end_date : periodEnd) -
          Date.parse(
            l.start_date > `${period}-01` ? l.start_date : `${period}-01`,
          )) /
          86400000),
  }));
  const denominator = weights.reduce((sum, row) => sum + row.weight, 0);
  let allocated = 0;
  const allocations = (accountingMaster ? [] : weights).map(
    ({ lease, weight }, index) => {
      const amount =
        index === weights.length - 1
          ? Math.round((total - allocated) * 100) / 100
          : Math.round(((total * weight) / denominator) * 100) / 100;
      allocated += amount;
      return {
        tenantId: lease.tenant_id,
        leaseId: lease.id,
        unitId: lease.unit_id,
        amount,
        share: weight / denominator,
      };
    },
  );
  const record = {
    id: id(),
    meterId,
    propertyId: meter.propertyId,
    period,
    previous,
    value,
    consumption,
    coefficient:meter.coefficient??1,
    rawConsumption:Math.round((value-previous)*1e10)/1e10,
    tariff: accountingMaster ? 0 : meter.tariff,
    amount: total,
    allocations,
    unallocated: weights.length ? 0 : total,
    createdBy: user.id,
    createdAt: now(),
  };
  return db.transaction(() => {
    db.data.resource_readings.push(record);
    db.audit(user, "reading_added", "meter", meterId, record);
    return record;
  });
}
export function addWorkLog(db, user, ticketId, body) {
  const ticket = db.getById("tickets", ticketId);
  if (!ticket) throw new Error("Заявка не найдена");
  checkProperty(db, user, ticket.property_id);
  if (
    !["admin", "manager"].includes(user.role) &&
    !(user.role === "worker" && ticket.assigned_to === user.id)
  )
    throw Object.assign(new Error("Нет прав на учёт работ"), { status: 403 });
  if (!isOpenTicket(ticket.status))
    throw new Error("Учёт работ закрыт: сначала возобновите заявку");
  const service = db.getById("service_catalog", ticket.service_id);
  const analytics = workLogAnalytics(db, ticket, body);
  const hours = requireNumber(body.hours ?? 0, "Часы", 0, 744);
  const materialCost = requireNumber(body.materialCost ?? 0, "Стоимость ТМЦ");
  const record = {
    id: id(),
    description: text(body.description, "Работа / ТМЦ", true),
    ...analytics,
    hours,
    hourlyRate: service?.hourlyRate ?? 0,
    materialCost,
    cost:
      Math.round((hours * (service?.hourlyRate ?? 0) + materialCost) * 100) /
      100,
    createdBy: user.id,
    createdByName: user.full_name,
    createdAt: now(),
  };
  return db.transaction(() => {
    (ticket.work_logs ??= []).push(record);
    db.audit(user, "work_logged", "ticket", ticketId, record);
    return record;
  });
}
export function getOperations(db, user, { includeFloorplans = true, includeAudit = true } = {}) {
  // The same unit/property may occur in hundreds of records. Access decisions
  // belong to this actor and this snapshot only.
  const properties = new Map(), units = new Map();
  function scope(id) {
    if (!properties.has(id)) properties.set(id, canSeeProperty(db, user, id));
    return properties.get(id);
  }
  function canReadUnit(id) {
    if (!units.has(id)) units.set(id, contextCan(db, user, "workspace.read", "units", id));
    return units.get(id);
  }
  const staff = user.role !== "tenant";
  const manager = ["admin", "manager"].includes(user.role);
  const result = {};
  const hierarchy=staff?equipmentHierarchy(db,user):{zones:[],systems:[]};
  result.zones=hierarchy.zones;result.systems=hierarchy.systems;
  for (const [key, collection] of Object.entries(collections)) {
    if ((!staff && key !== "services" && key !== "news") ||
        (key === "floorplans" && !includeFloorplans)) {
      result[key] = [];
      continue;
    }
    let rows = db.data[collection].filter(
      (r) =>
        scope(r.propertyId) &&
        (!r.unitId || canReadUnit(r.unitId)),
    );
    if (key === "equipment") {
      const visible = rows.filter(r => contextCan(db, user, "workspace.read", "equipment", r.id));
      const unitsById = new Map(), unitsByProperty = new Map();
      if (visible.length) {
        for (const unit of db.data.units) {
          unitsById.set(unit.id, unit);
          if (!unitsByProperty.has(unit.property_id)) unitsByProperty.set(unit.property_id, []);
          unitsByProperty.get(unit.property_id).push(unit);
        }
      }
      rows = visible.map(r => {
        const unit = unitsById.get(r.unitId);
        const candidates = r.unitId ? (unit ? [unit] : []) : (unitsByProperty.get(r.propertyId) ?? []);
        return { ...r, servedUnitIds: candidates.filter(u => equipmentCoversUnit(db, r, u) && canReadUnit(u.id)).map(u => u.id) };
      });
    }
    if (key === "expenses")
      rows = rows.filter(
        (r) =>
          manager &&
          contextCan(db, user, "finance.read", "properties", r.propertyId),
      );
    if (key === "news")
      rows = rows.filter((r)=>canReadAnnouncement(db,user,r)).map((r)=>{
        if(manager && contextCan(db,user,'news.write','properties',r.propertyId))return r;
        const {recipientIds,filters,...visible}=r;return visible;
      });
    if (key === "services" && !manager) rows = rows.filter((r) => r.active);
    if (key === "meters")
      rows = rows.map((meter) => meterIntegration(db, meter));
    if (key === "floorplans")
      rows = rows.map((plan) => {
        const floor = plan.floorId ? db.getById("floors", plan.floorId) : null;
        const floorBuilding = floor
          ? db.getById("entrances", floor.entranceId)?.buildingId
          : null;
        return {
          ...plan,
          buildingId: plan.buildingId ?? floorBuilding ?? null,
          kind: floor
            ? "floor"
            : plan.buildingId
              ? "building"
              : (plan.kind ?? "site"),
          isDefault: plan.isDefault === true,
        };
      });
    result[key] = rows;
  }
  // Bind pricing provenance to the accepted historical submission, never to
  // the meter's current mapping (a local meter can be linked to 1C later).
  const readingSources = new Map();
  const readingKey = (meterId, propertyId, period, previous, value) =>
    JSON.stringify([meterId, propertyId, period, previous, value]);
  if (staff && db.data.resource_readings.length) {
    const readingPeriods = new Map(db.data.reading_periods.map(period => [period.id, period]));
    for (const submission of db.data.reading_submissions) {
      if (submission.status !== "accepted") continue;
      const period = readingPeriods.get(submission.periodId);
      if (!period) continue;
      const key = readingKey(submission.meterId, period.propertyId, period.startsOn.slice(0, 7), submission.previous, submission.value);
      // More than one exact candidate cannot establish a unique owner.
      readingSources.set(key, readingSources.has(key) ? false : Boolean(submission.sourceId));
    }
  }
  result.readings = staff
    ? db.data.resource_readings
        .filter(
          (r) =>
            scope(r.propertyId) &&
            contextCan(db, user, "workspace.read", "meters", r.meterId),
        )
        .map((r) => ({
          ...r,
          accountingOwned: readingSources.get(readingKey(r.meterId, r.propertyId, r.period, r.previous, r.value)) === true,
        }))
        .map((r) =>
          contextCan(db, user, "finance.read", "meters", r.meterId)
            ? r
            : (({ allocations, amount, tariff, unallocated, ...reading }) =>
                reading)(r),
        )
    : [];
  result.users = manager
    ? db.data.users
        .filter(
          (u) =>
            user.role === "admin" ||
            (u.role === "worker" && scope(u.property_id)),
        )
        .map((u) => ({
          ...publicUser(u),
          canEdit: hasPermission(user, "users.manage") && (
            user.role === "admin" || contextCan(db, user, "users.manage", "properties", u.property_id)
          ),
        }))
    : [];
  result.audit = includeAudit && hasPermission(user, "audit.read")
    ? db.data.audit_log.slice(-200).reverse().map(publicAuditEvent)
    : [];
  return result;
}
