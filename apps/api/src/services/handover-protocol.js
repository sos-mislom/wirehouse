import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { parseDto } from "../http/body.js";
import { handoverProtocolCreate } from "../../../../packages/contracts/src/handover.ts";
import { businessError, requiredRecord } from "../domain/accounting.js";
import { canReadHandover } from "../domain/handover-access.js";
import { requireContext } from "../domain/context-access.js";
import { canReadDocument, registerDocument } from "../domain/documents.js";

const font = fileURLToPath(new URL("../../assets/fonts/Onest.ttf", import.meta.url));
const clean = value => String(value ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
const states = { planned: "Запланирован", inspected: "Осмотрен", defects: "Есть замечания", corrected: "Готов к передаче", act_signed: "Акт подписан", keys_transferred: "Ключи переданы" };
const results = { ok: "В порядке", defect: "Замечание", not_applicable: "Не применимо" };
const defectStates = { open: "Открыто", resolved: "Устранено", verified: "Проверено" };
const date = value => value ? new Date(value).toLocaleString("ru-RU", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) + " UTC" : "Не зафиксировано";

function current(db, actor, id, revision) {
  const inspection = requiredRecord(db, "handover_inspections", id);
  if (!["admin", "manager"].includes(actor.role) || !canReadHandover(db, actor, inspection)) throw businessError("Протокол формирует управляющий осмотра", 403, "HANDOVER_FORBIDDEN");
  requireContext(db, actor, "portfolio.write", "units", inspection.unitId);
  requireContext(db, actor, "documents.write", "leases", inspection.leaseId);
  requireContext(db, actor, "documents.read", "leases", inspection.leaseId);
  if (inspection.revision !== revision) throw businessError("Осмотр изменился. Обновите данные", 409, "VERSION_CONFLICT");
  return inspection;
}

export function handoverProtocolSnapshot(db, inspection) {
  const lease = requiredRecord(db, "leases", inspection.leaseId), unit = requiredRecord(db, "units", inspection.unitId), property = requiredRecord(db, "properties", inspection.propertyId);
  return {
    id: inspection.id, revision: inspection.revision, title: inspection.title, status: inspection.status,
    property: property.name, address: property.address, unit: unit.number, contract: lease.contract_number,
    plannedAt: inspection.plannedAt, inspectedAt: inspection.inspectedAt,
    participants: inspection.participantIds.map(id => db.getById("users", id)?.full_name ?? "Участник"),
    checklist: structuredClone(inspection.checklist),
    defects: db.data.handover_defects.filter(row => row.inspectionId === inspection.id).map(row => ({
      title: row.title, description: row.description, status: row.status, dueAt: row.dueAt,
      responsible: row.responsibleId ? db.getById("users", row.responsibleId)?.full_name ?? "Ответственный" : "Не назначен",
    })),
  };
}

/** Plain text only: no HTML, external assets, links, scripts or signature fields. */
export async function renderHandoverProtocol(snapshot, version, createdAt) {
  if (JSON.stringify(snapshot).length > 600000) throw businessError("Осмотр слишком велик для одного протокола", 413, "HANDOVER_PROTOCOL_TOO_LARGE");
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margins: { top: 44, bottom: 44, left: 44, right: 44 }, font,
      info: { Title: "Протокол осмотра помещения", Author: "Склад Контур", Subject: "Внутренний операционный протокол", CreationDate: new Date(createdAt) } });
    const chunks = []; let length = 0;
    doc.on("data", chunk => { length += chunk.length; if (length > 10 * 1024 * 1024) doc.destroy(businessError("Протокол превышает допустимый размер", 413, "HANDOVER_PROTOCOL_TOO_LARGE")); else chunks.push(chunk); });
    doc.on("error", reject); doc.on("end", () => resolve(Buffer.concat(chunks)));
    const text = value => doc.fontSize(10).fillColor("#17202a").text(clean(value), { lineGap: 2, paragraphGap: 6 });
    const heading = value => { doc.moveDown(0.5); doc.fontSize(12).fillColor("#17202a").text(value); doc.moveDown(0.3); };
    try {
      doc.fontSize(19).text("Протокол осмотра помещения"); doc.moveDown(0.4);
      text("Результаты осмотра помещения · Внутренний протокол");
      text(`Источник: сайт «Склад Контур»\nВерсия документа: ${version} · версия осмотра: ${snapshot.revision}\nОсмотр: ${snapshot.id}\nСформирован: ${date(createdAt)}`);
      heading("Помещение и договор");
      text(`${snapshot.property}\n${snapshot.address}\nПомещение: ${snapshot.unit}\nДоговор: ${snapshot.contract}\n${snapshot.title}\nЭтап: ${states[snapshot.status]}\nПлан осмотра: ${date(snapshot.plannedAt)}\nОсмотр проведён: ${date(snapshot.inspectedAt)}`);
      heading("Участники"); snapshot.participants.forEach((name, index) => text(`${index + 1}. ${name}`));
      heading("Чек-лист"); snapshot.checklist.forEach((item, index) => {
        text(`${index + 1}. ${item.label}\nРезультат: ${results[item.result] ?? "Не проверено"}${item.required ? " · обязательный пункт" : ""}${item.comment ? `\nПримечание: ${item.comment}` : ""}`);
      });
      heading("Замечания");
      if (!snapshot.defects.length) text("Замечания не зарегистрированы.");
      snapshot.defects.forEach((item, index) => text(`${index + 1}. ${item.title}\n${item.description}\nСостояние: ${defectStates[item.status]}\nОтветственный: ${item.responsible}\nСрок: ${date(item.dueAt)}`));
      doc.end();
    } catch (error) { doc.destroy(); reject(error); }
  });
}

export async function generateHandoverProtocol(db, actor, id, input, fileStorage) {
  const { revision } = parseDto(handoverProtocolCreate, input), inspection = current(db, actor, id, revision);
  const pins = db.data.handover_documents.filter(pin => pin.inspectionId === id && pin.purpose === "protocol");
  const previous = pins.find(pin => pin.snapshot.inspectionRevision === revision);
  if (previous) {
    const document = requiredRecord(db, "entity_documents", previous.documentId);
    if (!canReadDocument(db, actor, document.id)) throw businessError("Протокол недоступен", 403);
    if (!await fileStorage.exists({ key: fileStorage.keyFor(document.storageKind, document.storedName) })) throw businessError("Сохранённый протокол отсутствует в хранилище", 503, "HANDOVER_PROTOCOL_UNAVAILABLE");
    return { document: previous.snapshot, duplicate: true };
  }
  const latest = pins.map(pin => requiredRecord(db, "entity_documents", pin.documentId)).sort((a, b) => b.version - a.version)[0];
  const version = latest ? latest.version + 1 : 1, stamp = new Date().toISOString();
  const content = await renderHandoverProtocol(handoverProtocolSnapshot(db, inspection), version, stamp);
  current(db, actor, id, revision);
  const storedName = crypto.randomUUID() + ".pdf", key = fileStorage.keyFor("documents", storedName);
  await fileStorage.put({ key, content, contentType: "application/pdf" });
  const before = structuredClone(db.data);
  try {
    current(db, actor, id, revision);
    const duplicate = db.data.handover_documents.find(pin => pin.inspectionId === id && pin.purpose === "protocol" && pin.snapshot.inspectionRevision === revision);
    if (duplicate) { await fileStorage.delete({ key }); return { document: duplicate.snapshot, duplicate: true }; }
    const registered = registerDocument(db, actor, {
      name: `Протокол осмотра помещения ${clean(db.getById("units", inspection.unitId).number).replace(/\n/g, " ")} · версия осмотра ${revision}.pdf`,
      category: "other", mimeType: "application/pdf", accessLevel: "context", issuedOn: stamp.slice(0, 10),
      links: [{ entityType: "leases", entityId: inspection.leaseId, phase: "general" }],
    }, storedName, content.length, { sha256: crypto.createHash("sha256").update(content).digest("hex") });
    const document = db.getById("entity_documents", registered.id);
    if (latest) Object.assign(document, { familyId: latest.familyId ?? latest.id, version, previousVersionId: latest.id, versionReason: `Версия осмотра ${revision}` });
    const snapshot = { documentId: document.id, version, name: document.name, source: "site", sourceId: null, sourceVersion: null, sha256: document.sha256, inspectionRevision: revision, templateVersion: 1 };
    db.data.handover_documents.push({ id: crypto.randomUUID(), inspectionId: id, defectId: null, documentId: document.id, documentVersion: version, purpose: "protocol", snapshot, linkedBy: actor.id, createdAt: stamp });
    db.audit(actor, "handover_protocol_generated", "handover_inspections", id, { revision, documentId: document.id, version });
    return { document: snapshot, duplicate: false };
  } catch (error) { Object.assign(db.data, before); await fileStorage.delete({ key }); throw error; }
}
