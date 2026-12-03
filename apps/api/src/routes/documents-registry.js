import crypto from "node:crypto";
import { contextCan, requireContext } from "../domain/context-access.js";
import path from "node:path";
import { parseJsonBody } from "../http/body.js";
import { authenticateSource,businessError, requiredRecord } from "../domain/accounting.js";
import { hasPermission } from "../../../../packages/contracts/src/permissions.ts";
import {
  listDocumentTemplates,
  readDocumentTemplate,
} from "../services/document-templates.js";
import {
  canReadDocument,
  listDocuments,
  listTicketDocuments,
  validateDocumentLinks,
  registerDocument,
  registerDocumentVersion,
  registerSourceDocument,
  renderServiceAct,
} from "../domain/documents.js";
import { createDocumentAccess } from "../services/document-access.js";
import {decodeDocumentUpload,decodeSourceDocumentUpload} from "../services/document-upload.js";
export function createDocumentsRegistryRoutes({
  db,
  requireAuth,
  ok,
  json,
  fileStorage,
  sanitizeFilename,
  documentAccessSecret,
  isSessionActive = async () => false,
  notifyDocumentChanges = async () => {},
  exchangeEnvironment,
}) {
  const access=documentAccessSecret?.length>=32 ? createDocumentAccess({secret:documentAccessSecret}) : null;
  async function atomicMetadata(fn) {
    const before=structuredClone(db.data);
    try{return await fn();}catch(error){Object.assign(db.data,before);throw error;}
  }
  async function sendFile(response,doc) {
    response.setHeader?.("Access-Control-Allow-Origin","*");
    response.setHeader?.("Access-Control-Expose-Headers","Content-Disposition");
    if(doc.url?.startsWith("service-act:")) {
      const act=requiredRecord(db,"service_acts",doc.url.slice(12));
      response.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Content-Disposition":`attachment; filename*=UTF-8''${encodeURIComponent(doc.name)}`,"X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'","Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"});
      response.end(renderServiceAct(act));return;
    }
    if(doc.url)throw businessError("Неизвестный тип документа",409);
    const content=await fileStorage.get({key:doc.externalKey??fileStorage.keyFor(doc.storageKind,doc.storedName)});
    if(!content)throw businessError("Файл отсутствует в хранилище",404);
    if(doc.sha256 && crypto.createHash("sha256").update(content).digest("hex")!==doc.sha256)throw businessError("Содержимое файла изменилось в хранилище",409,"DOCUMENT_CONTENT_CHANGED");
    response.writeHead(200,{"Content-Type":doc.mimeType,"Content-Length":content.length,"Content-Disposition":`attachment; filename*=UTF-8''${encodeURIComponent(doc.name)}`,"X-Content-Type-Options":"nosniff","Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"});
    response.end(content);
  }
  return async (request, response, url) => {
    const sourceMatch=url.pathname.match(/^\/api\/integrations\/accounting\/([a-zA-Z0-9-]+)\/documents$/);
    if (!sourceMatch&&!/^\/api\/documents(?:\/|$)/.test(url.pathname)) return false;
    try {
      if(sourceMatch) {
        if(request.method!=="POST")throw businessError("Метод не поддерживается",405);
        const source=authenticateSource(db,sourceMatch[1],request.headers.authorization?.replace(/^Bearer /,""));
        if(source.environment!==exchangeEnvironment)throw businessError("Источник другой среды",409,"ENVIRONMENT_MISMATCH");
        const body=await parseJsonBody(request),content=decodeSourceDocumentUpload(body),sha256=crypto.createHash("sha256").update(content).digest("hex");
        const storedName=crypto.randomUUID()+path.extname(sanitizeFilename(body.fileName)),key=fileStorage.keyFor("documents",storedName);
        await fileStorage.put({key,content,contentType:body.mimeType});
        let result;
        try{result=await atomicMetadata(async()=>{
          const registered=registerSourceDocument(db,source,body,storedName,content.length,sha256);
          if(!registered.duplicate)await notifyDocumentChanges({documentId:registered.item.id,version:registered.item.version});
          return registered;
        });}catch(error){await fileStorage.delete({key});throw error;}
        if(result.duplicate)await fileStorage.delete({key});
        ok(response,result);return true;
      }
      const granted=url.pathname.match(/^\/api\/documents\/access\/([A-Za-z0-9_.-]+)$/);
      if(granted && request.method==="GET") {
        if(!access)throw businessError("Временные ссылки не настроены",503);
        const claim=access.read(granted[1]);
        const actor=db.getById("users",claim.userId);
        const document=requiredRecord(db,"entity_documents",claim.documentId);
        if(!actor || !await isSessionActive({userId:claim.userId,sessionId:claim.sessionId}) || !canReadDocument(db,actor,document.id) || (document.version??1)!==claim.version)throw businessError("Доступ к документу закрыт",403,"DOCUMENT_ACCESS_DENIED");
        await sendFile(response,document);return true;
      }
      const actor = requireAuth(request, response);
      if (!actor) return true;
      if (
        request.method === "GET" &&
        url.pathname === "/api/documents/templates"
      ) {
        if (!hasPermission(actor, "documents.read"))
          throw businessError("Нет доступа к документам", 403);
        const entityType = url.searchParams.get("entityType") || undefined;
        const entityId = url.searchParams.get("entityId") || undefined;
        if (entityId) {
          if (!entityType) throw businessError("Укажите тип записи");
          requireContext(db, actor, "documents.read", entityType, entityId);
        }
        ok(response, { items: listDocumentTemplates({ entityType }) });
        return true;
      }
      const templateFile = url.pathname.match(
        /^\/api\/documents\/templates\/([a-z0-9-]+)\/(pdf|docx)$/,
      );
      if (request.method === "GET" && templateFile) {
        if (!hasPermission(actor, "documents.read"))
          throw businessError("Нет доступа к документам", 403);
        const file = await readDocumentTemplate(
          templateFile[1],
          templateFile[2],
        );
        if (!file) throw businessError("Шаблон не найден", 404);
        response.writeHead(200, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Expose-Headers": "Content-Disposition",
          "Content-Type": file.mimeType,
          "Content-Length": file.content.length,
          "Content-Disposition": `${templateFile[2] === "pdf" ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=300",
          ETag: `"${file.sha256}"`,
        });
        response.end(file.content);
        return true;
      }
      if (
        request.method === "GET" &&
        url.pathname === "/api/documents/contexts"
      ) {
        ok(response, {
          buildings: db.data.buildings
            .filter((r) =>
              contextCan(db, actor, "documents.read", "buildings", r.id),
            )
            .map(({ id, name, propertyId }) => ({ id, name, propertyId })),
          maintenancePlans: db.data.maintenance_plans.filter((r)=>contextCan(db,actor,"documents.read","maintenance_plans",r.id)).map(({id,name,propertyId})=>({id,name,propertyId})),
        });
        return true;
      }
      if (request.method === "GET" && url.pathname === "/api/documents") {
        const type = url.searchParams.get("entityType"),
          id = url.searchParams.get("entityId");
        const query = url.searchParams.get("q") ?? "";
        if (type === "tickets" && id && url.searchParams.get("includeInstructions") === "1") {
          ok(response, { items: listTicketDocuments(db, actor, id, query) });
          return true;
        }
        ok(response, {
          items: listDocuments(db, actor, {query}).filter(
            (d) =>
              !type ||
              d.links.some(
                (l) => l.entityType === type && (!id || l.entityId === id),
              ),
          ),
        });
        return true;
      }
      const detailMatch=url.pathname.match(/^\/api\/documents\/([a-zA-Z0-9-]+)$/);
      if(detailMatch && request.method==="GET") {
        const item=listDocuments(db,actor,{history:true}).find((d)=>d.id===detailMatch[1]);
        if(!item)throw businessError("Документ недоступен",404);
        ok(response,{items:[item]});return true;
      }
      const accessMatch=url.pathname.match(/^\/api\/documents\/([a-zA-Z0-9-]+)\/access$/);
      if(accessMatch && request.method==="POST") {
        await parseJsonBody(request);
        const doc=requiredRecord(db,"entity_documents",accessMatch[1]);
        if(!canReadDocument(db,actor,doc.id))throw businessError("Нет доступа к документу",403);
        if(!access)throw businessError("Временные ссылки не настроены",503);
        const grant=access.issue({actor,document:doc});
        ok(response,{url:`/api/documents/access/${grant.token}`,expiresAt:grant.expiresAt});return true;
      }
      const versionMatch=url.pathname.match(/^\/api\/documents\/([a-zA-Z0-9-]+)\/versions$/);
      if(versionMatch && request.method==="GET") {
        const doc=requiredRecord(db,"entity_documents",versionMatch[1]);
        if(!canReadDocument(db,actor,doc.id))throw businessError("Нет доступа к документу",403);
        ok(response,{items:listDocuments(db,actor,{history:true}).filter((d)=>d.familyId===(doc.familyId??doc.id)).sort((a,b)=>b.version-a.version)});return true;
      }
      if(request.method==="POST" && url.pathname==="/api/documents/external") {
        const body=await parseJsonBody(request);
        if(actor.role!=="admin")throw businessError("Подключение файлового архива доступно администратору",403);
        if(fileStorage.driver!=="s3" || !fileStorage.isSafeKey(body.storageKey))throw businessError("Внешний архив не настроен",409);
        validateDocumentLinks(db,actor,body);
        if(!await fileStorage.exists({key:body.storageKey}))throw businessError("Файл отсутствует в архиве",404);
        const item=await atomicMetadata(async()=>{
          const document=registerDocument(db,actor,body,`external-${crypto.randomUUID()}`,body.sizeBytes,{externalKey:body.storageKey});
          await notifyDocumentChanges({documentId:document.id,version:1,actorId:actor.id});
          return document;
        });
        ok(response,{item});return true;
      }
      if (request.method === "POST" && (url.pathname === "/api/documents" || versionMatch)) {
        let body = await parseJsonBody(request);
        if(versionMatch) {
          const previous=requiredRecord(db,"entity_documents",versionMatch[1]);
          if(previous.source==="one_c" || previous.url)throw businessError("Документ источника изменяют в исходной системе",409,"SOURCE_DOCUMENT_IMMUTABLE");
          body={...body,links:db.data.document_links.filter((l)=>l.documentId===previous.id).map(({entityType,entityId,phase})=>({entityType,entityId,phase}))};
        }
        validateDocumentLinks(db, actor, body);
        const content = decodeDocumentUpload(body);
        const storedName =
            crypto.randomUUID() + path.extname(sanitizeFilename(body.fileName)),
          key = fileStorage.keyFor("documents", storedName);
        await fileStorage.put({ key, content, contentType: body.mimeType });
        try {
          const details={sha256:crypto.createHash("sha256").update(content).digest("hex")};
          const item=await atomicMetadata(async()=>{
            const document=versionMatch
              ? registerDocumentVersion(db,actor,versionMatch[1],body,storedName,content.length,details)
              : registerDocument(db,actor,body,storedName,content.length,details);
            await notifyDocumentChanges({documentId:document.id,version:document.version??1,actorId:actor.id});
            return document;
          });
          ok(response,{item});
        } catch (error) {
          await fileStorage.delete({ key });
          throw error;
        }
        return true;
      }
      const match = url.pathname.match(
        /^\/api\/documents\/([a-zA-Z0-9-]+)\/file$/,
      );
      if (match && request.method === "GET") {
        const doc = requiredRecord(db, "entity_documents", match[1]);
        if (!canReadDocument(db, actor, doc.id))
          throw businessError("Нет доступа к документу", 403);
        await sendFile(response,doc);
        return true;
      }
      throw businessError("Маршрут не найден", 404);
    } catch (error) {
      json(response, error.status ?? 400, {
        error: error.message,
        code: error.code ?? "INVALID_REQUEST",
      });
    }
    return true;
  };
}
