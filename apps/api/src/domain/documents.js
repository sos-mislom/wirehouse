import {documentCategoryLabels, documentEntities} from "../../../../packages/contracts/src/document-labels.ts";
import crypto from "node:crypto";
import { contextCan, entityContext } from "./context-access.js";
import { businessError, requiredRecord } from "./accounting.js";
import { canReadHandover } from "./handover-access.js";
const now = () => new Date().toISOString();
const metadata = (row) => ({familyId:row.id, version:1, source:"site", accessLevel:"context", previousVersionId:null, versionReason:null, sha256:null, capturedAt:null, ...row});
const publicDocument = ({ storedName, storageKind, externalKey, sourcePayloadHash, ...row }, links) => ({
  ...metadata(row),
  ...row,
  external:Boolean(externalKey),
  links,
});
export function canReadDocument(db, actor, documentId) {
  const document = db.getById("entity_documents", documentId);
  if (document) {
    const protocolPins = protocolDocumentPins(db, document.id);
    if (protocolPins.length && !protocolPins.some(pin => canReadHandover(db, actor, db.getById("handover_inspections", pin.inspectionId)))) return false;
  }
  return Boolean(
    document && !(document.accessLevel === "staff" && actor?.role === "tenant") &&
    db.data.document_links.some(
      (l) => l.documentId === documentId && canReadLink(db, actor, document, l),
    ),
  );
}
function protocolDocumentPins(db, documentId) {
  return (db.data.handover_documents ?? []).filter(pin => pin.purpose === "protocol" && pin.documentId === documentId);
}
function canReadLink(db, actor, document, link) {
  const at = document.issuedOn ?? document.createdAt.slice(0, 10);
  return (
    contextCan(
      db,
      actor,
      "documents.read",
      link.entityType,
      link.entityId,
      undefined,
      at,
    ) &&
    (!["act", "contract", "lease", "appendix", "invoice", "payment", "receipt"].includes(
      document.category,
    ) ||
      contextCan(
        db,
        actor,
        "finance.read",
        link.entityType,
        link.entityId,
        undefined,
        at,
      ))
  );
}
/** @param {{history?: boolean, query?: string, families?: Set<string>}} [options] */
export function listDocuments(db, actor, options = {}) {
  const {history = false, query = "", families} = options;
  const accessible = db.data.entity_documents
    .filter(d => !families || families.has(d.familyId ?? d.id))
    .filter((d) => canReadDocument(db, actor, d.id))
    .map((d) =>
      publicDocument(
        {...d,authorName:db.getById("users",d.uploadedBy)?.full_name??null},
        db.data.document_links.filter(
          (l) => l.documentId === d.id && canReadLink(db, actor, d, l),
        ),
      ),
    );
  const latest = new Map();
  for(const document of accessible) if(!latest.has(document.familyId) || latest.get(document.familyId).version < document.version)latest.set(document.familyId,document);
  const search=query.trim().toLocaleLowerCase("ru-RU");
  return accessible.filter(d => {
    if (!history && latest.get(d.familyId)?.id !== d.id) return false;
    if (!search) return true;
    const metadata = [d.name, d.category, documentCategoryLabels[d.category], d.source, d.source === "one_c" ? "1С" : "bytrix",
      d.version, d.sourceVersion, d.authorName, d.accessLevel,
      d.accessLevel === "staff" ? "Сотрудникам" : "По правам записи",
      d.createdAt, d.issuedOn, ...d.links.map(l => [l.entityType, documentEntities[l.entityType], l.entityId].join(" "))];
    return metadata.join(" ").toLocaleLowerCase("ru-RU").includes(search);
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// The ticket's Documents tab includes technical instructions inherited from
// its real work location/equipment. All returned links have already passed
// the document ACL; ticket access alone never grants access to a file.
export function listTicketDocuments(db, actor, ticketId, query = "") {
  const ticket = requiredRecord(db, "tickets", ticketId);
  if (!contextCan(db, actor, "workspace.read", "tickets", ticketId) ||
      (actor.role === "worker" && ticket.assigned_to !== actor.id))
    throw businessError("Нет доступа к документам заявки", 403);
  const unit = db.getById("units", ticket.unit_id);
  const floor = unit?.floor_id && db.getById("floors", unit.floor_id);
  const entrance = floor && db.getById("entrances", floor.entranceId);
  const context = {
    properties: ticket.property_id, buildings: entrance?.buildingId,
    units: ticket.unit_id, equipment: ticket.equipment_id,
    maintenance_plans: ticket.maintenance_plan_id,
  };
  const direct = link => link.entityType === "tickets" && link.entityId === ticketId;
  const inherited = link => context[link.entityType] === link.entityId;
  const ids = new Set(db.data.document_links.filter(link => direct(link) || inherited(link)).map(link => link.documentId));
  const families = new Set(db.data.entity_documents.filter(doc => ids.has(doc.id)).map(doc => doc.familyId ?? doc.id));
  return listDocuments(db, actor, {query, families}).filter(doc => doc.links.some(link =>
    direct(link) || (doc.category === "instruction" && inherited(link))
  ));
}
export function validateDocumentLinks(db, actor, body) {
  let propertyId = null;
  const seen = new Set();
  return {
    links: body.links.map((link) => {
      const ctx = entityContext(db, link.entityType, link.entityId);
      if (!ctx) throw businessError("Не найдена связь документа", 404);
      const writePermission =
        link.entityType === "tickets"
          ? "tickets.write"
          : link.entityType === "meters" && body.category === "photo"
            ? "readings.submit"
            : "documents.write";
      if (
        !contextCan(db, actor, writePermission, link.entityType, link.entityId)
      )
        throw businessError(
          "Нет права прикрепить документ в этом контексте",
          403,
        );
      if (
        actor.role === "worker" &&
        link.entityType === "tickets" &&
        requiredRecord(db, "tickets", link.entityId).assigned_to !== actor.id
      )
        throw businessError("Заявка назначена другому исполнителю", 403);
      if (propertyId && propertyId !== ctx.propertyId)
        throw businessError(
          "Связи документа должны относиться к одному объекту",
        );
      propertyId = ctx.propertyId;
      const key = link.entityType + ":" + link.entityId;
      if (seen.has(key)) throw businessError("Связь повторяется");
      seen.add(key);
      let revision = null;
      if (link.phase !== "general") {
        if (
          link.entityType !== "tickets" ||
          body.category !== "photo" ||
          !body.mimeType.startsWith("image/")
        )
          throw businessError("Фото этапа прикрепляют к заявке");
        const workflow = db.data.ticket_workflows.find(
          (w) => w.ticketId === link.entityId,
        );
        if (!workflow) throw businessError("Отсутствует процесс заявки", 409);
        if (["accepted", "closed", "rejected"].includes(workflow.state))
          throw businessError("Заявка уже завершена", 409);
        if (
          link.phase === "after" &&
          !["in_progress", "paused"].includes(workflow.state)
        )
          throw businessError(
            "Фото результата добавляют после начала работ",
            409,
          );
        revision =
          link.phase === "before"
            ? workflow.termsVersion
            : workflow.resultVersion;
      }
      return { ...link, propertyId, revision };
    }),
    get propertyId() {
      return propertyId;
    },
  };
}
export function registerDocument(db, actor, body, storedName, sizeBytes, details = {}) {
  const validated = validateDocumentLinks(db, actor, body),
    stamp = now(),
    id = crypto.randomUUID();
  const row = {
    id,
    familyId:id,
    version:1,
    previousVersionId:null,
    versionReason:null,
    source:"site",
    sourceId:null,
    sourceExternalId:null,
    sourceVersion:null,
    accessLevel:body.accessLevel ?? "context",
    sha256:details.sha256 ?? null,
    capturedAt:body.capturedAt ?? null,
    captureLocalTime:body.captureLocalTime ?? null,
    sourcePayloadHash:null,
    issuedOn:body.issuedOn??null,
    externalKey:details.externalKey ?? null,
    propertyId: validated.propertyId,
    name: body.name,
    category: body.category,
    storedName,
    storageKind: details.externalKey ? "external" : "documents",
    mimeType: body.mimeType,
    url: null,
    uploadedBy: actor.id,
    sizeBytes,
    createdAt: stamp,
    updatedAt: stamp,
  };
  db.data.entity_documents.push(row);
  for (const { propertyId, ...link } of validated.links)
    db.data.document_links.push({
      ...link,
      id: crypto.randomUUID(),
      documentId: id,
      createdAt: stamp,
    });
  return publicDocument(
    row,
    db.data.document_links.filter((l) => l.documentId === id),
  );
}
export function registerDocumentVersion(db, actor, previousId, body, storedName, sizeBytes, details={}) {
  const previous=requiredRecord(db,"entity_documents",previousId);
  if(!canReadDocument(db,actor,previous.id))throw businessError("Нет доступа к документу",403);
  if(protocolDocumentPins(db,previous.id).length)throw businessError("Протокол формируется из текущей версии осмотра",409,"HANDOVER_PROTOCOL_IMMUTABLE");
  if(previous.source==="one_c" || previous.url)throw businessError("Документ источника изменяют в исходной системе",409,"SOURCE_DOCUMENT_IMMUTABLE");
  if(previous.updatedAt!==body.updatedAt)throw businessError("Документ уже изменён. Обновите список",409,"VERSION_CONFLICT");
  const familyId=previous.familyId??previous.id;
  if(db.data.entity_documents.some((d)=>(d.familyId??d.id)===familyId && (d.version??1)>(previous.version??1)))throw businessError("У документа уже есть новая версия",409,"VERSION_CONFLICT");
  if(body.category!==previous.category || (body.accessLevel??"context")!==(previous.accessLevel??"context"))throw businessError("Новая версия сохраняет категорию и уровень доступа исходного документа");
  if(details.sha256 && previous.sha256===details.sha256)throw businessError("Этот файл уже сохранён в текущей версии",409,"DOCUMENT_CONTENT_UNCHANGED");
  const links=db.data.document_links.filter((l)=>l.documentId===previousId).map(({entityType,entityId,phase})=>({entityType,entityId,phase}));
  const created=registerDocument(db,actor,{...body,links},storedName,sizeBytes,details);
  const row=db.getById("entity_documents",created.id);
  Object.assign(row,{familyId,version:(previous.version??1)+1,previousVersionId:previousId,versionReason:body.reason});
  return publicDocument(row,db.data.document_links.filter((l)=>l.documentId===row.id));
}
export function registerSourceDocument(db,source,body,storedName,sizeBytes,sha256) {
  const fingerprint=crypto.createHash("sha256").update(JSON.stringify({name:body.name,category:body.category,mimeType:body.mimeType,issuedOn:body.issuedOn,accessLevel:body.accessLevel??"context",capturedAt:body.capturedAt??null,captureLocalTime:body.captureLocalTime??null,links:[...body.links].sort((a,b)=>(a.entityType+":"+a.externalId).localeCompare(b.entityType+":"+b.externalId)),sha256})).digest("hex");
  const family=db.data.entity_documents.filter((d)=>d.source==="one_c"&&d.sourceId===source.id&&d.sourceExternalId===body.externalId);
  const existing=family.find((d)=>d.sourceVersion===body.version);
  if(existing) {
    if(existing.sourcePayloadHash!==fingerprint)throw businessError("Версия документа источника уже содержит другие данные",409,"SOURCE_DOCUMENT_VERSION_CONFLICT");
    return {item:publicDocument(existing,db.data.document_links.filter((l)=>l.documentId===existing.id)),duplicate:true};
  }
  const previous=family.sort((a,b)=>b.sourceVersion-a.sourceVersion)[0];
  if(previous&&body.version<=previous.sourceVersion)throw businessError("Получена устаревшая версия документа",409,"SOURCE_DOCUMENT_STALE_VERSION");
  let propertyId=null;const seen=new Set();
  const links=body.links.map(({entityType,externalId})=>{
    const external=db.data.external_links.find((r)=>r.sourceId===source.id&&r.entityType===(entityType==="personal_accounts"?"accounts":entityType)&&r.externalId===externalId);
    const account=entityType==="personal_accounts"?db.data.personal_accounts.find((r)=>r.sourceId===source.id&&r.externalId===externalId):null;
    const entityId=account?.id??external?.localId;
    const context=entityId&&entityContext(db,entityType,entityId);
    if(!context)throw businessError("Документ ссылается на неизвестную запись источника",409,"SOURCE_DOCUMENT_LINK_MISSING");
    if(propertyId&&context.propertyId!==propertyId)throw businessError("Связи документа должны относиться к одному объекту");
    propertyId=context.propertyId;
    const key=entityType+":"+entityId;if(seen.has(key))throw businessError("Связь документа повторяется");seen.add(key);
    return {entityType,entityId,phase:"general",revision:null};
  });
  const id=crypto.randomUUID(),stamp=now();
  const row={id,propertyId,name:body.name,category:body.category,storedName,storageKind:"documents",mimeType:body.mimeType,url:null,uploadedBy:null,sizeBytes,createdAt:stamp,updatedAt:stamp,issuedOn:body.issuedOn,familyId:previous?.familyId??id,version:previous?(previous.version??1)+1:1,previousVersionId:previous?.id??null,versionReason:null,source:"one_c",sourceId:source.id,sourceExternalId:body.externalId,sourceVersion:body.version,sourcePayloadHash:fingerprint,accessLevel:body.accessLevel??"context",sha256,capturedAt:body.capturedAt??null,captureLocalTime:body.captureLocalTime??null,externalKey:null};
  db.data.entity_documents.push(row);
  for(const link of links)db.data.document_links.push({...link,id:crypto.randomUUID(),documentId:id,createdAt:stamp});
  return {item:publicDocument(row,db.data.document_links.filter((l)=>l.documentId===id)),duplicate:false};
}
export function registerExistingDocument(db, type, record) {
  const isTicket = type === "tickets",
    entityId = isTicket ? record.ticket_id : record.lease_id;
  const ctx = entityContext(db, type, entityId);
  if (!ctx || !record.uploaded_by) return;
  const stamp = record.created_at;
  db.data.entity_documents.push({
    id: record.id,
    propertyId: ctx.propertyId,
    name: record.file_name,
    category: isTicket
      ? record.mime_type?.startsWith("image/")
        ? "photo"
        : "other"
      : record.document_category,
    storedName: record.stored_name,
    storageKind: isTicket ? "tickets" : "documents",
    mimeType: record.mime_type,
    url: null,
    uploadedBy: record.uploaded_by,
    sizeBytes: record.size_bytes,
    createdAt: stamp,
    updatedAt: stamp,
  });
  db.data.document_links.push({
    id: crypto.randomUUID(),
    documentId: record.id,
    entityType: type,
    entityId,
    phase: "general",
    revision: null,
    createdAt: stamp,
  });
}
export function removeExistingDocument(db, id) {
  if ((db.data.handover_documents ?? []).some(link => link.documentId === id) ||
      (db.data.handover_inspections ?? []).some(row => row.actSnapshot?.documentId === id))
    throw businessError("Документ закреплён в истории осмотра; удалить его нельзя", 409, "HANDOVER_DOCUMENT_PINNED");
  const existing=db.getById("entity_documents",id);
  if(existing?.source==="one_c" || db.data.entity_documents.some((d)=>d.previousVersionId===id))throw businessError("Документ сохраняется в истории версий",409,"SOURCE_DOCUMENT_IMMUTABLE");
  if (
    db.data.reading_submissions.some((r) => r.photoDocumentId === id) ||
    db.data.audit_log.some(
      (event) =>
        event.action === "reading_photo_corrected" &&
        event.entityType === "reading_submissions" &&
        (event.changes.previousPhotoDocumentId === id ||
          event.changes.photoDocumentId === id),
    ) ||
    db.data.document_links.some(
      (l) => l.documentId === id && l.phase !== "general",
    )
  )
    throw businessError(
      "Документ используется в процессе; удалить его нельзя",
      409,
    );
  db.data.document_links = db.data.document_links.filter(
    (l) => l.documentId !== id,
  );
  db.data.entity_documents = db.data.entity_documents.filter(
    (d) => d.id !== id,
  );
}

export function registerActDocument(db, actor, act, ticket) {
  const stamp = act.createdAt,
    docId = crypto.randomUUID();
  db.data.entity_documents.push({
    id: docId,
    propertyId: act.propertyId,
    name: act.number + ".html",
    category: "act",
    storedName: null,
    storageKind: null,
    mimeType: "text/html",
    url: "service-act:" + act.id,
    uploadedBy: actor.id,
    sizeBytes: null,
    createdAt: stamp,
    updatedAt: stamp,
  });
  const links = [{ entityType: "tickets", entityId: ticket.id }];
  if (ticket.lease_id)
    links.push({ entityType: "leases", entityId: ticket.lease_id });
  const account = db.data.ticket_workflows.find(
    (w) => w.ticketId === ticket.id,
  )?.accountId;
  if (account)
    links.push({ entityType: "personal_accounts", entityId: account });
  for (const l of links)
    db.data.document_links.push({
      ...l,
      id: crypto.randomUUID(),
      documentId: docId,
      phase: "general",
      revision: null,
      createdAt: stamp,
    });
}
const escape = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export function renderServiceAct(act) {
  const s = act.snapshot;
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(act.number)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:960px;margin:40px auto;padding:16px;color:#222}table{border-collapse:collapse;width:100%}td,th{padding:8px;border:1px solid #ccc;text-align:left}h1{font-size:24px}@media print{body{margin:0}}</style><h1>Акт выполненных работ ${escape(act.number)}</h1><p>Дата: ${escape(act.date)}</p><p>Объект: ${escape(s.propertyName)}<br>Заявка: ${escape(s.ticketNumber)}<br>Заказчик: ${escape(s.tenantName)}<br>Исполнитель: ${escape(s.contractorName)}</p><table><thead><tr><th>Работа / материал</th><th>Количество</th><th>Цена</th><th>Сумма</th></tr></thead><tbody>${s.lines.map((l) => `<tr><td>${escape(l.description)}</td><td>${escape(l.quantity)} ${escape(l.unit)}</td><td>${escape(l.unitPrice)}</td><td>${escape(l.total)}</td></tr>`).join("")}</tbody></table><p><strong>Итого: ${escape(act.total)} ₽</strong></p><p>Заказчик: ____________________ &nbsp; Исполнитель: ____________________</p></html>`;
}
