import test from 'node:test';
import assert from 'node:assert/strict';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {handoverFixture} from './handover-fixture.mjs';
import {generateHandoverProtocol,renderHandoverProtocol} from '../apps/api/src/services/handover-protocol.js';
import {updateHandover,answerHandoverChecklist,handoverDetails} from '../apps/api/src/domain/handover.js';
import {canReadDocument,listDocuments,registerDocumentVersion} from '../apps/api/src/domain/documents.js';

const storage=()=>{const files=new Map();let puts=0;return{files,get puts(){return puts;},keyFor:(kind,name)=>kind+'/'+name,exists:async({key})=>files.has(key),get:async({key})=>files.get(key),put:async({key,content})=>{puts++;files.set(key,content);},delete:async({key})=>files.delete(key)};};
async function contents(bytes){const task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:false}),pdf=await task.promise;let text='';const annotations=[];for(let n=1;n<=pdf.numPages;n++){const page=await pdf.getPage(n);text+=(await page.getTextContent()).items.map(item=>item.str).join('')+'\n';annotations.push(...await page.getAnnotations());}const pages=pdf.numPages;await task.destroy();return{text,pages,annotations};}

test('Real PDF is stored and pinned once per inspection revision, retains history and never signs or transfers keys',async t=>{
 const f=handoverFixture(t),fs=storage();let item=f.plan().item;const state=JSON.stringify(f.db.getById('handover_inspections',item.id));
 const first=await generateHandoverProtocol(f.db,f.manager,item.id,{revision:item.revision},fs);assert.equal(first.duplicate,false);assert.equal(first.document.source,'site');assert.equal(first.document.version,1);
 const doc=f.db.getById('entity_documents',first.document.documentId),bytes=fs.files.get('documents/'+doc.storedName);assert.equal(bytes.subarray(0,5).toString(),'%PDF-');assert.equal(doc.mimeType,'application/pdf');assert.equal(doc.category,'other');assert.equal(doc.sizeBytes,bytes.length);assert.match(doc.sha256,/^[a-f0-9]{64}$/);
 const pdf=await contents(bytes);for(const value of ['Протокол осмотра помещения','Результаты осмотра помещения','Внутренний протокол','Осмотреть отделку',f.lease.contract_number,f.manager.full_name,f.worker.full_name])assert.ok(pdf.text.includes(value),value);assert.deepEqual(pdf.annotations,[]);
 assert.equal(JSON.stringify(f.db.getById('handover_inspections',item.id)),state,'Generation changes neither revision nor workflow/signature/keys facts');
 const counts=[f.db.data.entity_documents.length,f.db.data.handover_documents.length,f.db.data.audit_log.length];const repeat=await generateHandoverProtocol(f.db,f.manager,item.id,{revision:item.revision},fs);assert.equal(repeat.duplicate,true);assert.equal(repeat.document.documentId,doc.id);assert.equal(fs.puts,1);assert.deepEqual([f.db.data.entity_documents.length,f.db.data.handover_documents.length,f.db.data.audit_log.length],counts);
 item=answerHandoverChecklist(f.db,f.manager,item.id,{revision:item.revision,reason:'Осмотр выполнен',answers:[{id:item.checklist[0].id,result:'ok',comment:'Покрытие целое'}]});
 await assert.rejects(generateHandoverProtocol(f.db,f.manager,item.id,{revision:1},fs),error=>error.code==='VERSION_CONFLICT');
 const second=await generateHandoverProtocol(f.db,f.manager,item.id,{revision:item.revision},fs),next=f.db.getById('entity_documents',second.document.documentId);assert.equal(next.familyId,doc.familyId);assert.equal(next.previousVersionId,doc.id);assert.equal(next.version,2);assert.equal(doc.version,1);assert.equal(fs.files.get('documents/'+doc.storedName),bytes);assert.equal(handoverDetails(f.db,f.worker,item.id).documents.filter(pin=>pin.purpose==='protocol').length,2);
 assert.throws(()=>registerDocumentVersion(f.db,f.manager,next.id,{updatedAt:next.updatedAt,category:'other',accessLevel:'context'},'replacement.pdf',20),error=>error.code==='HANDOVER_PROTOCOL_IMMUTABLE');
});

test('Protocol registry access follows the exact live inspection participant list, not merely the lease',async t=>{
 const f=handoverFixture(t),fs=storage();let item=f.plan({participantIds:[f.manager.id,f.worker.id]}).item;
 const generated=await generateHandoverProtocol(f.db,f.manager,item.id,{revision:item.revision},fs),id=generated.document.documentId;
 assert.equal(canReadDocument(f.db,f.worker,id),true);assert.equal(canReadDocument(f.db,f.tenantUser,id),false,'A lease owner who was not invited cannot read the private protocol');assert.equal(listDocuments(f.db,f.tenantUser).some(doc=>doc.id===id),false);
 await assert.rejects(generateHandoverProtocol(f.db,f.worker,item.id,{revision:item.revision},fs),error=>error.status===403);
 item=updateHandover(f.db,f.manager,item.id,{revision:item.revision,title:item.title,plannedAt:item.plannedAt,participantIds:[f.manager.id],reason:'Состав участников изменён'});
 assert.equal(canReadDocument(f.db,f.worker,id),false);assert.equal(listDocuments(f.db,f.worker).some(doc=>doc.id===id),false);
});

test('Metadata failure and post-render revision conflict remove only the new file and leave prior protocol/history unchanged',async t=>{
 const f=handoverFixture(t),fs=storage();let item=f.plan().item;const first=await generateHandoverProtocol(f.db,f.manager,item.id,{revision:item.revision},fs);
 item=answerHandoverChecklist(f.db,f.manager,item.id,{revision:item.revision,reason:'Осмотр выполнен',answers:[{id:item.checklist[0].id,result:'ok',comment:'Без замечаний'}]});
 const before=JSON.stringify(f.db.data),existingKeys=[...fs.files.keys()],audit=f.db.audit;f.db.audit=()=>{throw new Error('injected audit failure');};
 await assert.rejects(generateHandoverProtocol(f.db,f.manager,item.id,{revision:item.revision},fs),/injected audit failure/);f.db.audit=audit;assert.equal(JSON.stringify(f.db.data),before);assert.deepEqual([...fs.files.keys()],existingKeys);assert.ok(f.db.getById('entity_documents',first.document.documentId));
 const put=fs.put;fs.put=async file=>{await put(file);f.db.getById('handover_inspections',item.id).revision++;};
 await assert.rejects(generateHandoverProtocol(f.db,f.manager,item.id,{revision:item.revision},fs),error=>error.code==='VERSION_CONFLICT');assert.deepEqual([...fs.files.keys()],existingKeys);
});

test('Long multipage Cyrillic text retains its end, literal markup never becomes actions, and oversized snapshots fail explicitly',async()=>{
 const note='Проверка длинного примечания и состояния покрытия. '.repeat(300)+'КОНЕЦ_ПРИМЕЧАНИЯ';
 const snapshot={id:'inspection',revision:3,title:'Осмотр <script>alert(1)</script>',status:'inspected',property:'Северный склад',address:'ул. Складская, 10',unit:'101',contract:'А-101',plannedAt:'2026-12-03T08:00:00Z',inspectedAt:'2026-12-03T09:00:00Z',participants:['Иван Иванов'],checklist:[{label:'Отделка',required:true,result:'ok',comment:note}],defects:[{title:'Замечание <img src=x onerror=alert(1)>',description:note+'КОНЕЦ_ДЕФЕКТА',status:'open',dueAt:null,responsible:'Иван Иванов'}]};
 const pdf=await contents(await renderHandoverProtocol(snapshot,1,'2026-12-03T10:00:00Z'));assert.ok(pdf.pages>=4);assert.ok(pdf.text.includes('КОНЕЦ_ПРИМЕЧАНИЯ'));assert.ok(pdf.text.includes('КОНЕЦ_ДЕФЕКТА'));assert.ok(pdf.text.includes('<script>alert(1)</script>'));assert.deepEqual(pdf.annotations,[]);
 await assert.rejects(renderHandoverProtocol({...snapshot,title:'А'.repeat(600001)},1,'2026-12-03T10:00:00Z'),error=>error.status===413&&error.code==='HANDOVER_PROTOCOL_TOO_LARGE');
});
