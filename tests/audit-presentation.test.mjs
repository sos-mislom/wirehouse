import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'vite';

test('Audit business projection preserves zero, false, deletion history and safe downloads without raw unknown fields',async(t)=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wirehouse-audit-view-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 await build({configFile:false,logLevel:'silent',build:{ssr:path.resolve('apps/web/src/features/platform/audit-presentation.ts'),outDir:dir,rollupOptions:{output:{entryFileNames:'view.mjs'}}}});
 const {auditPresentation,auditDisplayValue,auditActionLabel,auditEntityLabel}=await import(pathToFileURL(path.join(dir,'view.mjs')));
 const event={id:'event',actorName:'Ирина Волкова',action:'updated',entityType:'meters',entityId:'private-row-id',createdAt:'2026-11-29T10:00:00Z',changes:{before:{name:'Вода 101',coefficient:1,active:true,amount:20},after:{name:'Вода у входа',coefficient:2,active:false,amount:0,password_hash:'must-not-copy',unknownProviderBody:{token:'must-not-copy'}},requestId:'must-not-copy'}};
 const view=auditPresentation(event);assert.equal(view.items.length,4);assert.equal(view.items.find(i=>i.key==='amount').after,0);assert.equal(view.items.find(i=>i.key==='active').after,false);assert.equal(auditDisplayValue(false,'active'),'Нет');
 assert.equal(view.download.changes.find(i=>i.field==='Сумма').after,'0');assert.ok(!JSON.stringify(view.download).includes('must-not-copy'));assert.ok(!JSON.stringify(view.download).includes('private-row-id'));assert.equal(auditActionLabel('unknown_action'),'Изменение');assert.equal(auditEntityLabel('unknown_table'),'Запись');
 const removed=auditPresentation({...event,action:'deleted',changes:{before:{name:'Старые ворота',active:true},after:null}});assert.equal(removed.download.action,'Удалено');assert.equal(removed.download.changes.find(i=>i.field==='Название').before,'Старые ворота');assert.equal(removed.download.changes.find(i=>i.field==='Название').after,'—');
 const reason=auditPresentation({...event,changes:{reason:'Деталь доставят завтра',password:'must-not-copy',source:'internal'}});assert.equal(reason.paired,false);assert.deepEqual(reason.download.changes,[{field:'Основание',after:'Деталь доставят завтра'}]);
});
