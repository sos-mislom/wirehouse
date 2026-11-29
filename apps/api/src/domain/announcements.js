import crypto from "node:crypto";
import {
  announcementFilters,
  announcementPreviewInput,
} from "../../../../packages/contracts/src/announcements.ts";
import { parseDto } from "../http/body.js";
import { canSeeProperty, contextCan, entityContext } from "./context-access.js";

const day = () => new Date().toISOString().slice(0, 10);
const error = (message, status = 400, code = "ANNOUNCEMENT_INVALID") =>
  Object.assign(new Error(message), { status, code });
export function requireAnnouncementAuthor(db, actor, propertyId) {
  if (!db.getById("properties", propertyId))
    throw error("Объект не найден", 404);
  if (
    !["admin", "manager"].includes(actor.role) ||
    !contextCan(db, actor, "news.write", "properties", propertyId)
  )
    throw error(
      "Нет права публиковать объявления этого объекта",
      403,
      "ANNOUNCEMENT_FORBIDDEN",
    );
}
export function announcementUnitBuilding(db, unit) {
  const floor = unit.floor_id && db.getById("floors", unit.floor_id);
  const entrance = floor && db.getById("entrances", floor.entranceId);
  if (entrance) return entrance.buildingId;
  // Legacy/native units may carry the building label before a floor is linked.
  // Only an exact, unambiguous label within the same property may resolve it.
  const matches = db.data.buildings.filter(
    (b) => b.propertyId === unit.property_id && b.name === unit.building,
  );
  return matches.length === 1 ? matches[0].id : null;
}
function permittedAssignments(db,user,propertyId,occurredOn=null){
  const at=day();return db.data.user_assignments.filter(a=>{
    if(a.userId!==user.id||a.revokedAt||a.validFrom>at||!a.permissions.includes('workspace.read'))return false;
    if(user.role==='tenant'?!['owner','tenant'].includes(a.businessRole):a.businessRole!==user.role)return false;
    const context=entityContext(db,({property:'properties',unit:'units',lease:'leases',account:'personal_accounts'})[a.scopeType],a.scopeId);if(context?.propertyId!==propertyId)return false;
    let end=a.validTo;
    if(a.businessRole==='tenant'){const lease=db.getById('leases',context.leaseIds[0]);if(lease&&(!end||lease.end_date<end))end=lease.end_date;}
    return !end||end>=at||Boolean(occurredOn&&a.retainHistory&&occurredOn<=end);
  });
}
function currentAssignments(db,user,propertyId){return user.role==='admin'||permittedAssignments(db,user,propertyId).length>0;}
function currentBusinessRoles(db, user, propertyId,occurredOn=null) {
  if (user.role === "admin") return new Set(["admin"]);
  return new Set(permittedAssignments(db,user,propertyId,occurredOn).map(a=>a.businessRole));
}
export function matchesAnnouncement(db, user, record,occurredOn=null) {
  if (
    user.is_active !== 1 ||
    !canSeeProperty(db, user, record.propertyId) ||
    !(user.role==='admin'||permittedAssignments(db,user,record.propertyId,occurredOn).length)
  )
    return false;
  if (record.audience === "staff" && user.role === "tenant") return false;
  const roles = currentBusinessRoles(db, user, record.propertyId,occurredOn);
  if (record.audience === "tenants" && !roles.has("tenant")) return false;
  const filters = record.filters ?? {};
  if (filters.roles?.length && !filters.roles.some((role) => roles.has(role)))
    return false;
  if (filters.userIds?.length && !filters.userIds.includes(user.id))
    return false;
  if (
    filters.buildingIds?.length &&
    !db.data.units.some(
      (u) =>
        u.property_id === record.propertyId &&
        filters.buildingIds.includes(announcementUnitBuilding(db, u)) &&
          contextCan(db, user, "workspace.read", "units", u.id,undefined,occurredOn),
    )
  )
    return false;
  return true;
}
export function validateAnnouncementFilters(db, actor, propertyId, input) {
  const filters = parseDto(announcementFilters, input ?? {});
  for (const buildingId of filters.buildingIds) {
    const building = db.getById("buildings", buildingId);
    if (!building || building.propertyId !== propertyId)
      throw error("Строение недоступно на выбранном объекте");
  }
  for (const userId of filters.userIds) {
    const user = db.getById("users", userId);
    if (
      !user ||
      user.is_active !== 1 ||
      !canSeeProperty(db, user, propertyId) ||
      !currentAssignments(db, user, propertyId)
    )
      throw error("Один из выбранных получателей недоступен на объекте");
  }
  return filters;
}
export function announcementOptions(db, actor, propertyId) {
  requireAnnouncementAuthor(db, actor, propertyId);
  return {
    buildings: db.data.buildings
      .filter((b) => b.propertyId === propertyId)
      .map(({ id, name }) => ({ id, name })),
    users: db
      .listUsers()
      .filter(
        (u) =>
          u.id !== actor.id &&
          matchesAnnouncement(db, u, {
            propertyId,
            audience: "all",
            filters: {},
          }),
      )
      .map((u) => ({ id: u.id, fullName: u.full_name, role: u.role })),
  };
}
export function previewAnnouncement(db, actor, input) {
  const body = parseDto(announcementPreviewInput, input);
  requireAnnouncementAuthor(db, actor, body.propertyId);
  body.filters = validateAnnouncementFilters(
    db,
    actor,
    body.propertyId,
    body.filters,
  );
  if (body.expiresAt && body.expiresAt < day())
    throw error("Срок публикации уже прошёл");
  const recipients = db
    .listUsers()
    .filter((u) => u.id !== actor.id && matchesAnnouncement(db, u, body))
    .sort((a, b) => a.id.localeCompare(b.id));
  const material = {
    propertyId: body.propertyId,
    name: body.name,
    content: body.content,
    audience: body.audience,
    tone: body.tone,
    expiresAt: body.expiresAt ?? null,
    filters: {
      buildingIds: [...body.filters.buildingIds].sort(),
      roles: [...body.filters.roles].sort(),
      userIds: [...body.filters.userIds].sort(),
    },
  };
  const hash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({ material, recipientIds: recipients.map((u) => u.id) }),
    )
    .digest("hex");
  return {
    hash,
    count: recipients.length,
    recipients: recipients
      .slice(0, 200)
      .map((u) => ({ id: u.id, fullName: u.full_name, role: u.role })),
    truncated: recipients.length > 200,
    recipientUsers: recipients,
  };
}
export function canReadAnnouncement(db, user, record) {
  if (!record) return false;
  if (
    ["admin", "manager"].includes(user.role) &&
    contextCan(db, user, "news.write", "properties", record.propertyId)
  )
    return true;
  return Boolean(
    record.published &&
    (!record.expiresAt || record.expiresAt >= day()) &&
      matchesAnnouncement(db, user, record,(record.publishedAt??record.createdAt)?.slice(0,10)) &&
    (record.recipientIds == null || record.recipientIds.includes(user.id)),
  );
}
export function publishAnnouncement(db, actor, record, previewHash) {
  requireAnnouncementAuthor(db, actor, record.propertyId);
  const preview = previewAnnouncement(db, actor, {
    propertyId: record.propertyId,
    name: record.name,
    content: record.content,
    audience: record.audience,
    tone: record.tone,
    expiresAt: record.expiresAt,
    filters: record.filters,
  });
  if (preview.hash !== previewHash)
    throw error(
      "Состав получателей или текст изменились. Проверьте получателей ещё раз.",
      409,
      "ANNOUNCEMENT_PREVIEW_CHANGED",
    );
  if (!preview.count)
    throw error(
      "Нет получателей для выбранных условий",
      409,
      "ANNOUNCEMENT_NO_RECIPIENTS",
    );
  record.published = true;
  record.publishedAt = new Date().toISOString();
  record.publicationRevision = (record.publicationRevision ?? 0) + 1;
  record.recipientIds = preview.recipientUsers.map((u) => u.id);
  db.audit(actor, "announcement_published", "announcement", record.id, {
    revision: record.publicationRevision,
    filters: record.filters,
    recipientIds: record.recipientIds,
    count: record.recipientIds.length,
  });
  return preview.recipientUsers;
}
