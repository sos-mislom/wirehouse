import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {handoverFixture} from '../handover-fixture.mjs';
import {startBusinessHttp} from './http-fixture.mjs';
import {postgresFixture} from './helpers.mjs';
import {migrate} from '../../apps/api/src/persistence/migrate.js';
import {answerHandoverChecklist} from '../../apps/api/src/domain/handover.js';

test('Protocol HTTP/PDF registry, replay, exact-lease participant ACL, old grants and SQL rollback retain private inspection facts',{timeout:180000},async t=>{
 if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
 const f=handoverFixture(t),planned=f.plan({participantIds:[f.manager.id,f.worker.id]}).item;
 const {base,call,pg}=await startBusinessHttp(t,f);const route=`/api/handovers/${planned.id}/protocol`;
 const generated=await call(route,f.manager,'POST',{revision:planned.revision});assert.equal(generated.status,200,JSON.stringify(generated.body));const pin=generated.body.document;
 let state=await pg.readState();const inspection=state.handover_inspections.find(row=>row.id===planned.id),doc=state.entity_documents.find(row=>row.id===pin.documentId);assert.equal(inspection.status,'planned');assert.equal(inspection.revision,planned.revision);assert.equal(inspection.signedAt,null);assert.equal(inspection.keysTransferredAt,null);assert.equal(doc.source,'site');assert.equal(doc.version,1);
 const bytes=fs.readFileSync(`${f.dir}/documents/${doc.storedName}`);assert.equal(bytes.subarray(0,5).toString(),'%PDF-');assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),doc.sha256);
 const count=state.entity_documents.length;const repeated=await call(route,f.manager,'POST',{revision:planned.revision});assert.equal(repeated.status,200);assert.equal(repeated.body.duplicate,true);assert.equal(repeated.body.document.documentId,doc.id);assert.equal((await pg.readState()).entity_documents.length,count);assert.equal(fs.readdirSync(`${f.dir}/documents`).length,1);
 assert.equal((await call(route,f.worker,'POST',{revision:planned.revision})).status,403);
 assert.equal((await call(`/api/documents/${doc.id}`,f.tenantUser)).status,404);
 assert.equal((await call(`/api/documents/${doc.id}/file`,f.tenantUser)).status,403);
 assert.equal((await call(`/api/documents/${doc.id}/versions`,f.tenantUser)).status,403);
 assert.equal((await call(`/api/documents/${doc.id}/access`,f.tenantUser,'POST',{})).status,403);
 const outsiderList=await call(`/api/documents?entityType=leases&entityId=${planned.leaseId}`,f.tenantUser);assert.equal(outsiderList.body.items.some(item=>item.id===doc.id),false);
 const grant=await call(`/api/documents/${doc.id}/access`,f.worker,'POST',{});assert.equal(grant.status,200,JSON.stringify(grant.body));const oldUrl=base+grant.body.url;assert.equal((await fetch(oldUrl)).status,200);
 const removed=await call(`/api/handovers/${planned.id}`,f.manager,'PUT',{revision:planned.revision,title:planned.title,plannedAt:planned.plannedAt,participantIds:[f.manager.id],reason:'Состав участников изменён'});assert.equal(removed.status,200,JSON.stringify(removed.body));
 assert.equal((await fetch(oldUrl)).status,403,'A previously issued URL rechecks current inspection membership');
 assert.equal((await call(`/api/documents/${doc.id}/file`,f.worker)).status,403);
 assert.equal((await call(`/api/documents/${doc.id}`,f.worker)).status,404);
 assert.equal((await call(`/api/documents/${doc.id}/access`,f.worker,'POST',{})).status,403);
 assert.equal((await call('/api/documents?q=Протокол',f.worker)).body.items.some(item=>item.id===doc.id),false);
 const newer=await call(route,f.manager,'POST',{revision:removed.body.item.revision});assert.equal(newer.status,200,JSON.stringify(newer.body));assert.equal(newer.body.document.version,2);
 const currentDoc=(await pg.readState()).entity_documents.find(row=>row.id===newer.body.document.documentId);assert.equal(currentDoc.familyId,doc.familyId);assert.equal(currentDoc.previousVersionId,doc.id);
 const manual=await call(`/api/documents/${currentDoc.id}/versions`,f.manager,'POST',{name:'Подмена.pdf',fileName:'replacement.pdf',mimeType:'application/pdf',contentBase64:bytes.toString('base64'),issuedOn:new Date().toISOString().slice(0,10),category:'other',accessLevel:'context',updatedAt:currentDoc.updatedAt,reason:'Нештатная замена'});assert.equal(manual.status,409,JSON.stringify(manual.body));assert.equal(manual.body.code,'HANDOVER_PROTOCOL_IMMUTABLE');assert.equal(fs.readdirSync(`${f.dir}/documents`).length,2);
 const changed=await call(`/api/handovers/${planned.id}`,f.manager,'PUT',{revision:removed.body.item.revision,title:'Повторный осмотр',plannedAt:planned.plannedAt,participantIds:[f.manager.id],reason:'Уточнение плана'});assert.equal(changed.status,200);
 state=await pg.readState();const files=fs.readdirSync(`${f.dir}/documents`).sort();
 await pg.pool.query("CREATE FUNCTION warehouse.fail_protocol_for_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.purpose='protocol' THEN RAISE EXCEPTION 'injected protocol commit failure' USING ERRCODE='23514'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_protocol_for_test BEFORE INSERT ON warehouse.handover_documents FOR EACH ROW EXECUTE FUNCTION warehouse.fail_protocol_for_test()");
 const failed=await call(route,f.manager,'POST',{revision:changed.body.item.revision});assert.ok(failed.status>=400,JSON.stringify(failed));assert.deepEqual(await pg.readState(),state);assert.deepEqual(fs.readdirSync(`${f.dir}/documents`).sort(),files,'Failed SQL flush removes the newly generated PDF through rollback cleanup');
 await pg.pool.query('DROP TRIGGER fail_protocol_for_test ON warehouse.handover_documents; DROP FUNCTION warehouse.fail_protocol_for_test()');
 const restored=await call(route,f.manager,'POST',{revision:changed.body.item.revision});assert.equal(restored.status,200);assert.equal(restored.body.document.version,3);
 await assert.rejects(pg.pool.query("INSERT INTO warehouse.handover_documents(id,inspection_id,document_id,document_version,purpose,snapshot,linked_by,created_at) SELECT $1,inspection_id,document_id,document_version,purpose,snapshot,linked_by,created_at FROM warehouse.handover_documents WHERE document_id=$2",[crypto.randomUUID(),doc.id]),error=>error.code==='23505');
});

test('Migration038 preserves existing inspections, signed acts, photo pins and documents while adding protocol constraints',{timeout:180000},async t=>{
 if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
 const f=handoverFixture(t);let item=f.plan().item;const act=f.act();f.photo();item=answerHandoverChecklist(f.db,f.manager,item.id,{revision:item.revision,reason:'Осмотр выполнен',answers:[{id:item.checklist[0].id,result:'ok',comment:''}]});item=f.transition(item,'inspect');item=f.transition(item,'correct');item=f.transition(item,'sign_act',{document:{documentId:act.id,version:1}});assert.equal(item.status,'act_signed');const pg=await postgresFixture(f.db.data);t.after(pg.cleanup);const baseline=await pg.readState();
 await pg.pool.query("DROP INDEX warehouse.handover_protocol_revision_unique; DROP INDEX warehouse.handover_protocol_document_unique; ALTER TABLE warehouse.handover_documents DROP CONSTRAINT handover_protocol_revision, DROP CONSTRAINT handover_documents_purpose_check, ADD CONSTRAINT handover_documents_purpose_check CHECK(purpose IN ('photo','act')); DELETE FROM warehouse.schema_migrations WHERE name='038-handover-protocol.sql'");
 assert.equal((await migrate(pg.pool)).status,'migrated');assert.deepEqual(await pg.readState(),baseline);assert.equal((await migrate(pg.pool)).status,'already-migrated');
});
