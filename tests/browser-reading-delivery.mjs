import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {build} from 'vite';
import {chromium} from 'playwright';

test('Readings expose safe reviewer errors, exact delivery filters and matching report exports on desktop and phone', {timeout:120000},async t=>{
 const base=path.resolve('.local/reading-delivery-ui');fs.mkdirSync(base,{recursive:true});
 const directory=fs.mkdtempSync(path.join(base,'run-')),dist=path.join(directory,'dist');
 let server,browser;const exports=[];
 t.after(async()=>{await browser?.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}});
 const safeMessage='Прибор не найден в 1С. Проверьте сопоставление прибора и повторите передачу.';
 const examples=[['queued','accepted','pending'],['failed','accepted','failed'],['unconfirmed','accepted','unconfirmed'],['posted','accepted','transferred'],['review','pending','not_accepted'],['rejected','rejected','not_accepted'],['local','accepted','not_required']];
 const data={
  meters:examples.map(([id],index)=>({id,name:`Водомер А-${101+index}`,propertyId:'property',unitId:'unit',resource:'water',measurementUnit:'m3',scope:'individual',active:true,initialValue:70,responsibleId:'worker'})),
  periods:[{id:'period',name:'Ноябрь 2026',propertyId:'property',startsOn:'2026-11-01',endsOn:'2026-12-31',photoRequired:false,thresholdPercent:50}],
  submissions:examples.map(([id,status,accountingStatus])=>({id,meterId:id,periodId:'period',propertyId:'property',sourceId:id==='local'?null:'accounting',value:70.812,previous:70,consumption:0.812,status,accountingStatus,accountingTransferredAt:id==='posted'?'2026-12-03T08:30:00Z':null,
   // Deliberately include a stale review-only error even in non-reviewer fixtures:
   // the UI must not leak its text when role/permission changes.
   accountingError:id==='failed'?{code:'NATIVE_READING_METER_NOT_FOUND',message:safeMessage}:null,
   anomaly:false,reason:'',photoDocumentId:null,submittedBy:'tenant',reviewedAt:status==='pending'?null:'2026-12-03T08:20:00Z',createdAt:'2026-12-03T08:00:00Z',updatedAt:'2026-12-03T08:20:00Z'})),readings:[],accounts:[]
 };
 server=http.createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://127.0.0.1').pathname;
  if(pathname==='/api/readings'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));return;}
  if(pathname==='/api/reports/readings/export'&&req.method==='POST'){
   let body='';for await(const chunk of req)body+=chunk;exports.push(JSON.parse(body));
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({fileName:'Показания.csv',mimeType:'text/csv',contentBase64:Buffer.from('Прибор;Передача в 1С\n').toString('base64')}));return;
  }
  const file=path.resolve(dist,'.'+pathname),chosen=file===dist?path.join(dist,'index.html'):file;
  if(!chosen.startsWith(dist+path.sep)||!fs.existsSync(chosen)||!fs.statSync(chosen).isFile()){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',chosen.endsWith('.js')?'text/javascript':chosen.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(chosen));
 });server.listen(0,'127.0.0.1');await once(server,'listening');const origin=`http://127.0.0.1:${server.address().port}`;
 fs.writeFileSync(path.join(directory,'index.html'),'<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
 const context=path.join(directory,'context.jsx').replaceAll('\\','/');
 fs.writeFileSync(context,`export function useWorkspace(){const q=new URLSearchParams(location.search),role=q.get('role')||'manager';return {session:{token:'isolated-delivery-token',user:{id:role,role,permissions:['workspace.read','readings.submit',...(role==='manager'&&q.get('review')!=='0'?['readings.review']:[])]}},overview:{properties:[{id:'property',name:'Логопарк Север'}],units:[{id:'unit',number:'А-101'}]},refreshWorkspace:async()=>{},readingNotification:null,setReadingNotification:()=>{}}}`);
 fs.writeFileSync(path.join(directory,'entry.jsx'),`import React from'react';import{createRoot}from'react-dom/client';import{ReadingsWorkspace}from'../../../apps/web/src/features/business/ReadingsWorkspace.tsx';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import{SidePanelPlacementProvider}from'../../../apps/web/src/ui/SidePanel.tsx';import'../../../apps/web/src/styles.css';createRoot(document.getElementById('root')).render(<RealtimeProvider><SidePanelPlacementProvider value={matchMedia('(max-width:1080px)').matches?'bottom':'side'}><main style={{padding:16,maxWidth:1200,margin:'auto',minWidth:0}}><ReadingsWorkspace/></main></SidePanelPlacementProvider></RealtimeProvider>);`);
 await build({root:directory,configFile:false,logLevel:'silent',worker:{format:'es'},esbuild:{jsx:'automatic'},plugins:[{name:'own-reading-delivery-context',enforce:'pre',resolveId(source){if(/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source))return context;}}],define:{'import.meta.env.VITE_WAREHOUSE_API_BASE_URL':JSON.stringify(origin)},build:{outDir:dist}});
 browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
 const filter=async(page,width,status,delivery)=>{
  if(width<=760){
   await page.getByRole('button',{name:/^Статус показания:/}).click();
   const dialog=page.getByRole('dialog',{name:'Фильтры показаний',exact:true});
   await dialog.getByRole('combobox',{name:'Статус показания',exact:true}).selectOption(status);
   await dialog.getByRole('combobox',{name:'Передача в 1С',exact:true}).selectOption(delivery);
   await dialog.getByRole('button',{name:'Применить',exact:true}).click();await dialog.waitFor({state:'hidden'});
  }else{
   await page.getByRole('combobox',{name:'Статус показания',exact:true}).selectOption(status);
   await page.getByRole('combobox',{name:'Передача в 1С',exact:true}).selectOption(delivery);
  }
 };
 for(const width of [360,390,1440])await t.test(`${width}px reviewer, delivery states and report filter`,async()=>{
  const page=await browser.newPage({viewport:{width,height:844},locale:'ru-RU'});page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
  try{
   await page.goto(origin);const register=page.getByRole('region',{name:'Показания',exact:true});const rows=register.locator('tbody tr');await rows.first().waitFor();await page.evaluate(()=>document.fonts.ready);
   assert.equal(await rows.count(),7);
   await register.getByRole('row').filter({hasText:'Водомер А-102'}).click();const detail=page.getByRole('dialog',{name:'Водомер А-102',exact:true});
   await detail.getByLabel('Причина отказа 1С').waitFor();assert.equal(await detail.getByLabel('Причина отказа 1С').textContent(),safeMessage);
   assert.equal(await detail.getByText('NATIVE_READING_METER_NOT_FOUND').count(),0,'Internal error code is not user copy');
   const timeline=detail.getByRole('list',{name:'Статусы показания',exact:true});await timeline.getByText('Принято',{exact:true}).waitFor();await timeline.getByText('Ошибка передачи',{exact:true}).waitFor();
   assert.equal(await timeline.getByText('Передано в 1С',{exact:true}).count(),0);
   await detail.evaluate(el=>Promise.all(el.parentElement.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{}))));
   await page.screenshot({path:path.join(directory,`reviewer-error-${width}.png`)});await page.keyboard.press('Escape');await detail.waitFor({state:'hidden'});
   if(width<760){const cta=await page.getByRole('button',{name:'Прикрепить показания',exact:true}).boundingBox(),button=await page.getByRole('button',{name:/^Статус показания:/}).boundingBox(),settings=await page.getByRole('button',{name:'Вид таблицы: Показания',exact:true}).boundingBox();assert.ok(Math.abs(cta.y-button.y)<1&&Math.abs(cta.y-settings.y)<1,'One mobile toolbar row');}
   await filter(page,width,'accepted','not_transferred');assert.equal(await rows.count(),3);for(const n of [101,102,103])await rows.filter({hasText:`Водомер А-${n}`}).waitFor();
   for(const n of [104,105,106,107])assert.equal(await rows.filter({hasText:`Водомер А-${n}`}).count(),0);
   await page.screenshot({path:path.join(directory,`not-transferred-${width}.png`),fullPage:true});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),'No horizontal overflow');
   await page.getByRole('button',{name:'Вид таблицы: Показания',exact:true}).click();await page.getByRole('button',{name:'Экспорт: Показания',exact:true}).click();
   const exported=page.waitForEvent('download');await page.getByRole('button',{name:'CSV (.csv)',exact:true}).click();await exported;
   const request=exports.at(-1);assert.deepEqual(request.filters,{status:'accepted',delivery:'not_transferred'});assert.deepEqual([...request.ids].sort(),['failed','queued','unconfirmed']);assert.ok(request.columns.includes('delivery'));
   // Settings remain open after an export; filters still operate in the toolbar.
   await page.getByRole('button',{name:'Вид таблицы: Показания',exact:true}).click();
   await filter(page,width,'accepted','transferred');assert.equal(await rows.count(),1);await rows.first().getByText('Передано в 1С',{exact:true}).waitFor();
   await filter(page,width,'pending','failed');assert.equal(await rows.count(),0);await filter(page,width,'','');assert.equal(await rows.count(),7,'Empty selection can be reset');
   assert.deepEqual(errors,[]);
  }finally{await page.close();}
 });
 for(const query of ['role=tenant','role=worker','role=manager&review=0'])await t.test(`${query}: review error hidden without current permission`,async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844},locale:'ru-RU'});page.setDefaultTimeout(10000);
  try{
   await page.goto(`${origin}/?${query}`);await page.getByRole('region',{name:'Показания',exact:true}).getByRole('row').filter({hasText:'Водомер А-102'}).click();
   const detail=page.getByRole('dialog',{name:'Водомер А-102',exact:true});await detail.waitFor();
   // Tenants see the outcome in their own words; 1С delivery states stay with staff.
   if(query==='role=tenant'){await detail.getByText('Передаётся в расчёт',{exact:true}).waitFor();assert.equal(await detail.getByText('Ошибка передачи',{exact:true}).count(),0);assert.equal(await page.getByText(/1С/).count(),0,'No 1С wording for tenants');}
   else await detail.getByText('Ошибка передачи',{exact:true}).waitFor();
   assert.equal(await detail.getByLabel('Причина отказа 1С').count(),0);assert.equal(await page.getByText(safeMessage,{exact:true}).count(),0);
  }finally{await page.close();}
 });
 console.log(`Retained local reading delivery captures: ${directory}`);
});
