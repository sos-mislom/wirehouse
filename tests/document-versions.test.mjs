import test from "node:test";
import assert from "node:assert/strict";
import {fixture} from "./fixtures.mjs";
import {registerDocument,registerDocumentVersion,registerSourceDocument,canReadDocument,listDocuments,removeExistingDocument} from "../apps/api/src/domain/documents.js";
import {saveSource,saveExternalLink} from "../apps/api/src/domain/accounting.js";
import {createDocumentAccess} from "../apps/api/src/services/document-access.js";
import {sourceDocumentInput} from "../packages/contracts/src/business-workflows.ts";
import {decodeDocumentUpload,decodeSourceDocumentUpload} from "../apps/api/src/services/document-upload.js";
const body=(f,extra={})=>({name:"Паспорт оборудования.pdf",category:"instruction",mimeType:"application/pdf",links:[{entityType:"units",entityId:f.unit.id,phase:"general"}],accessLevel:"context",...extra});
test("Native printed documents accept their bounded namespace and 1C line wrapping without changing byte validation",()=>{
 const content=Buffer.from("%PDF-1.4\n"+"native print bytes ".repeat(30)+"\n%%EOF\n");
 const canonical=content.toString("base64"),wrapped=canonical.match(/.{1,64}/g).join("\r\n")+"\r\n";
 const data={name:"Акт аренды.pdf",fileName:"act.pdf",mimeType:"application/pdf",category:"act",externalId:"rental_accrual_act:78317a9e-28d6-4157-9c91-b34860618dea",version:1,issuedOn:"2026-11-29",contentBase64:wrapped,links:[{entityType:"leases",externalId:"native-contract"}]};
 assert.equal(sourceDocumentInput.safeParse(data).success,true);
 for(const externalId of ["../act", "act/other", "act?x", "act\nother", "x".repeat(101)])assert.equal(sourceDocumentInput.safeParse({...data,externalId}).success,false);
 assert.deepEqual(decodeSourceDocumentUpload(data),content);
 assert.deepEqual(decodeSourceDocumentUpload({...data,contentBase64:canonical}),content);
 assert.throws(()=>decodeDocumentUpload(data),error=>error.status===400);
 for(const contentBase64 of [wrapped+"$",wrapped+"\t",wrapped+" ",canonical.slice(0,-1),null])assert.throws(()=>decodeSourceDocumentUpload({...data,contentBase64}),error=>error.status===400);
 assert.throws(()=>decodeSourceDocumentUpload({...data,contentBase64:Buffer.from("not a PDF").toString("base64")}),error=>error.code==="FILE_SIGNATURE_MISMATCH");
});
test("Technical versions preserve previous files, author, scope and a single current row",()=>{
 const f=fixture();try{
  const first=registerDocument(f.db,f.manager,body(f),"first.pdf",11,{sha256:"a".repeat(64)});
  const second=registerDocumentVersion(f.db,f.manager,first.id,{...body(f),updatedAt:first.updatedAt,reason:"Уточнена схема подключения"},"second.pdf",12,{sha256:"b".repeat(64)});
  assert.equal(second.familyId,first.id);assert.equal(second.version,2);assert.equal(second.previousVersionId,first.id);
  assert.equal(f.db.getById("entity_documents",first.id).storedName,"first.pdf");
  assert.deepEqual(listDocuments(f.db,f.manager).filter(d=>d.familyId===first.id).map(d=>d.id),[second.id]);
  assert.equal(listDocuments(f.db,f.manager,{history:true,query:"оборудования"}).length,2);
  assert.throws(()=>registerDocumentVersion(f.db,f.manager,first.id,{...body(f),updatedAt:first.updatedAt,reason:"Повтор"},"third.pdf",13),e=>e.code==="VERSION_CONFLICT");
  assert.throws(()=>removeExistingDocument(f.db,first.id),e=>e.status===409);
  assert.equal(listDocuments(f.db,f.manager,{history:true})[0].authorName,f.manager.full_name);
 }finally{f.cleanup();}
});
test("Private files do not enter tenant documents; native source files cannot be replaced or removed",()=>{
 const f=fixture();try{
  const doc=registerDocument(f.db,f.manager,body(f,{accessLevel:"staff"}),"private.pdf",10);
  const tenant=f.db.getTenantPortalUser(f.tenant.id);
  assert.equal(canReadDocument(f.db,tenant,doc.id),false);
  const row=f.db.getById("entity_documents",doc.id);Object.assign(row,{source:"one_c",sourceId:"source",sourceVersion:3,sourceExternalId:"native-document"});
  assert.throws(()=>registerDocumentVersion(f.db,f.admin,row.id,{...body(f,{accessLevel:"staff"}),updatedAt:row.updatedAt,reason:"Замена"},"new.pdf",12),e=>e.code==="SOURCE_DOCUMENT_IMMUTABLE");
  assert.throws(()=>removeExistingDocument(f.db,row.id),e=>e.code==="SOURCE_DOCUMENT_IMMUTABLE");
 }finally{f.cleanup();}
});
test("PPR files share the equipment/property context instead of broadening a tenant grant",()=>{
 const f=fixture();try{
  const id="maintenance-plan";f.db.data.maintenance_plans.push({id,name:"Осмотр вентиляции",propertyId:f.property.id,unitId:f.unit.id,createdAt:new Date().toISOString()});
  const doc=registerDocument(f.db,f.manager,body(f,{links:[{entityType:"maintenance_plans",entityId:id,phase:"general"}]}),"checklist.pdf",10);
  assert.ok(canReadDocument(f.db,f.manager,doc.id));assert.equal(doc.links[0].entityType,"maintenance_plans");
 }finally{f.cleanup();}
});
test("Signed grants are bound to user, session, exact version and a maximum five-minute expiry",()=>{
 let clock=1000000;
 const access=createDocumentAccess({secret:"private-signing-key-for-documents-123456",clock:()=>clock});
 const actor={id:"user-1",authSessionId:"session-1"},document={id:"doc-1",version:3};
 const grant=access.issue({actor,document}),read=access.read(grant.token);
 assert.equal(read.userId,actor.id);assert.equal(read.sessionId,actor.authSessionId);assert.equal(read.version,3);
 const [payload,signature]=grant.token.split(".");const changed=JSON.parse(Buffer.from(payload,"base64url"));changed.documentId="another";
 assert.throws(()=>access.read(Buffer.from(JSON.stringify(changed)).toString("base64url")+"."+signature),e=>e.status===403);
 clock+=300001;assert.throws(()=>access.read(grant.token),e=>e.code==="DOCUMENT_ACCESS_EXPIRED");
 assert.throws(()=>access.issue({actor:{id:"user"},document}),e=>e.code==="SESSION_REQUIRED");
 assert.throws(()=>createDocumentAccess({secret:"private-signing-key-for-documents-123456",ttlMs:300001}));
});
test("Source documents retain immutable native identity/version and reject foreign links and changed replays",()=>{
 const f=fixture();try{
  const source=saveSource(f.db,f.admin,null,{name:"Аренда",environment:"test",active:true});
  saveExternalLink(f.db,{sourceId:source.id,entityType:"leases",externalId:"native-lease",localId:f.lease.id,version:0});
  const data={name:"Акт аренды.pdf",category:"act",mimeType:"application/pdf",issuedOn:"2026-10-31",externalId:"native-act",version:1,accessLevel:"context",links:[{entityType:"leases",externalId:"native-lease"}]};
  const first=registerSourceDocument(f.db,source,data,"native1.pdf",11,"a".repeat(64));
  assert.equal(first.duplicate,false);assert.equal(first.item.source,"one_c");assert.equal(first.item.sourceVersion,1);assert.equal(first.item.uploadedBy,null);
  const repeated=registerSourceDocument(f.db,source,data,"unused.pdf",11,"a".repeat(64));
  assert.equal(repeated.duplicate,true);assert.equal(repeated.item.id,first.item.id);
  assert.throws(()=>registerSourceDocument(f.db,source,{...data,name:"Подмена.pdf"},"other.pdf",12,"b".repeat(64)),e=>e.code==="SOURCE_DOCUMENT_VERSION_CONFLICT");
  const second=registerSourceDocument(f.db,source,{...data,version:2},"native2.pdf",12,"b".repeat(64));
  assert.equal(second.item.familyId,first.item.id);assert.equal(second.item.previousVersionId,first.item.id);
  assert.equal(f.db.getById("entity_documents",first.item.id).storedName,"native1.pdf");
  assert.throws(()=>registerSourceDocument(f.db,{id:"other-source"},{...data,externalId:"another"},"bad.pdf",1,"c".repeat(64)),e=>e.code==="SOURCE_DOCUMENT_LINK_MISSING");
 }finally{f.cleanup();}
});
