import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {build} from 'vite';
import {chromium} from 'playwright';
import {fixture} from './fixtures.mjs';
import {saveOperation,getOperations,addWorkLog,runMaintenance} from '../apps/api/src/operations.js';
import {operationSchemas,workLogCreate} from '../packages/contracts/src/requests.ts';
import {createNormalizersService} from '../apps/api/src/services/normalizers.js';
import {presentTicket} from '../apps/api/src/domain/ticket-view.js';

test('Actual service, expense and ticket work forms persist analytics without changing rates at phone and desktop widths',{timeout:120000},async t=>{
 const f=fixture();t.after(f.cleanup);const writes=[];
 const base=path.resolve('.local/service-analytics-ui');fs.mkdirSync(base,{recursive:true});const directory=fs.mkdtempSync(path.join(base,'run-')),dist=path.join(directory,'dist');
 let server,browser;t.after(async()=>{await browser?.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}});
 const makeService=(name,extra={})=>saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name,active:true,...extra});
 const group=makeService('Эксплуатация',{code:'OPS',unit:'fixed'}),priced=makeService('Осмотр вентиляции',{code:'VENT',parentId:group.id,unit:'equipment_unit',hourlyRate:100});
 const leaf=makeService('Осмотр фильтра',{parentId:priced.id}),legacy=makeService('Уборка',{unit:null}),analytic=makeService('Обслуживание здания',{code:'BUILD',hourlyRate:900});
 saveOperation(f.db,f.admin,'services',null,{propertyId:f.other.id,name:'Другой объект',code:'FOREIGN'});
 const created=f.db.createTicket({unitId:f.unit.id,tenantId:f.tenant.id,leaseId:f.lease.id,serviceId:priced.id,assignedTo:f.worker.id,createdBy:f.manager.id,category:'electrical',priority:'medium',title:'Проверить вентиляцию',description:'Осмотр'});
 const normalize=createNormalizersService({db:f.db});
 const overview={properties:[f.property,f.other].map(normalize.normalizeProperty),units:[f.unit].map(normalize.normalizeUnit),leases:[f.lease].map(normalize.normalizeLease)};
 const publicTicket=()=>presentTicket(f.db,f.manager,normalize.normalizeTicket(f.db.getTicket(created.id)));
 server=http.createServer(async(req,res)=>{
  try{
   const pathname=new URL(req.url,'http://127.0.0.1').pathname;
   res.setHeader('Content-Type','application/json');
   if(pathname==='/api/operations'&&req.method==='GET'){res.end(JSON.stringify(getOperations(f.db,f.manager,{includeFloorplans:false})));return;}
   if(pathname==='/api/maintenance/options'){res.end(JSON.stringify({properties:overview.properties,teams:[]}));return;}
   if(pathname==='/api/maintenance'){res.end(JSON.stringify({templates:[],materials:[],contractors:[],estimates:[],estimateTicketIds:[],acts:[]}));return;}
   if(pathname==='/api/browser-ticket'){res.end(JSON.stringify(publicTicket()));return;}
   if(pathname.startsWith('/api/operations/')&&['PUT','POST'].includes(req.method)){
    let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);writes.push({path:pathname,method:req.method,body});
    if(pathname===`/api/operations/tickets/${created.id}/work`){const log=addWorkLog(f.db,f.manager,created.id,workLogCreate.parse(body));res.end(JSON.stringify({item:log}));return;}
    const [,kind,id]=pathname.match(/^\/api\/operations\/(services|expenses|plans)(?:\/([a-zA-Z0-9-]+))?$/)||[];
    if(kind){const item=saveOperation(f.db,f.manager,kind,id??null,operationSchemas[kind].parse(body));if(kind==='plans')runMaintenance(f.db);res.end(JSON.stringify({item}));return;}
   }
   const file=path.resolve(dist,'.'+pathname),chosen=file===dist?path.join(dist,'index.html'):file;
   if(!chosen.startsWith(dist+path.sep)||!fs.existsSync(chosen)||!fs.statSync(chosen).isFile()){res.writeHead(404);res.end();return;}
   res.setHeader('Content-Type',chosen.endsWith('.js')?'text/javascript':chosen.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(chosen));
  }catch(error){res.writeHead(error.status??400);res.end(JSON.stringify({message:error.message,code:error.code}));}
 });server.listen(0,'127.0.0.1');await once(server,'listening');const origin=`http://127.0.0.1:${server.address().port}`;
 fs.writeFileSync(path.join(directory,'index.html'),'<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
 fs.writeFileSync(path.join(directory,'entry.jsx'),`import React,{useState}from'react';import{createRoot}from'react-dom/client';import{OperationEditor}from'../../../apps/web/src/features/operations/OperationEditor.tsx';import{OperationCard}from'../../../apps/web/src/features/operations/OperationCard.tsx';import{TicketOperations}from'../../../apps/web/src/features/operations/TicketOperations.tsx';import{useOperationsModel}from'../../../apps/web/src/features/operations/useOperationsModel.tsx';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import{SidePanelPlacementProvider}from'../../../apps/web/src/ui/SidePanel.tsx';import{Button}from'../../../apps/web/src/ui/index.tsx';import'../../../apps/web/src/styles.css';import'../../../apps/web/src/features/operations/workspace.css';
 const initialTab=new URLSearchParams(location.search).get('tab')||'services';const overview=${JSON.stringify(overview)};
 function Harness(){const[ticket,setTicket]=useState(${JSON.stringify(publicTicket())});const refresh=async()=>{if(initialTab==='work')setTicket(await(await fetch('/api/browser-ticket')).json());};const model=useOperationsModel({token:'isolated-service-token',user:{id:${JSON.stringify(f.manager.id)},role:'manager'},overview,tickets:[],initialTab:initialTab==='work'?'services':initialTab,onRefresh:refresh,onUnit:()=>{},onTicket:()=>{}});return <main className="operations-page" style={{padding:16,maxWidth:1120,margin:'auto',minWidth:0}}>{initialTab==='work'?<TicketOperations token="isolated-service-token" ticket={ticket} operations={model.data} overview={overview} onRefresh={refresh} onUnit={()=>{}} onTenant={()=>{}} onTicket={()=>{}} tickets={[]} section="work"/>:<><Button onClick={model.create}>Добавить запись</Button>{model.rows.map(row=><section aria-label={row.name} key={row.id}><h2>{row.name}</h2><OperationCard model={model} row={row}/></section>)}{model.draft&&<OperationEditor key={model.draft.id||'new'} model={model}/>}</>}</main>}
 createRoot(document.getElementById('root')).render(<RealtimeProvider><SidePanelPlacementProvider value={matchMedia('(max-width:1080px)').matches?'bottom':'side'}><Harness/></SidePanelPlacementProvider></RealtimeProvider>);`);
 await build({root:directory,configFile:false,logLevel:'silent',worker:{format:'es'},esbuild:{jsx:'automatic'},define:{'import.meta.env.VITE_WAREHOUSE_API_BASE_URL':JSON.stringify(origin)},build:{outDir:dist}});
 browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
 const settle=async(panel)=>panel.evaluate(el=>Promise.all(el.parentElement.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{}))));
 for(const width of [390,1440])await t.test(`${width}px service create/edit, expense clearing, work allocation`,async()=>{
  const page=await browser.newPage({viewport:{width,height:844},locale:'ru-RU'});page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
  try{
   await page.goto(origin);await page.getByRole('region',{name:'Осмотр вентиляции',exact:true}).waitFor();await page.getByRole('button',{name:'Добавить запись',exact:true}).click();
   let dialog=page.getByRole('dialog',{name:'Новая запись · Услуги',exact:true});await dialog.waitFor();
   const name=`Уборка помещения ${width}`,code=`CLEAN-${width}`;
   await dialog.getByLabel('Название *',{exact:true}).fill(name);await dialog.getByLabel('Код услуги',{exact:true}).fill('bad code');
   const before=writes.length;await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();assert.equal(writes.length,before,'Invalid code blocked before sending');assert.equal(await dialog.getByLabel('Код услуги',{exact:true}).evaluate(el=>el.validity.patternMismatch),true);
   await dialog.getByLabel('Код услуги',{exact:true}).fill(code);await dialog.getByLabel('Родительская услуга',{exact:true}).selectOption(group.id);await dialog.getByLabel('Единица измерения',{exact:true}).selectOption('m2');
   await settle(dialog);await page.screenshot({path:path.join(directory,`service-form-${width}.png`)});await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();await dialog.waitFor({state:'hidden'});
   assert.equal(writes.at(-1).body.code,code);assert.equal(writes.at(-1).body.parentId,group.id);assert.equal(writes.at(-1).body.unit,'m2');
   let card=page.getByRole('region',{name,exact:true});await card.getByText('м²',{exact:true}).waitFor();await card.getByRole('button',{name:'Изменить',exact:true}).click();dialog=page.getByRole('dialog',{name:'Редактирование · Услуги',exact:true});
   assert.equal(await dialog.getByLabel('Код услуги',{exact:true}).evaluate(el=>el.readOnly),true);await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
   await page.getByRole('region',{name:'Осмотр вентиляции',exact:true}).getByRole('button',{name:'Изменить',exact:true}).click();dialog=page.getByRole('dialog',{name:'Редактирование · Услуги',exact:true});
   const values=await dialog.getByLabel('Родительская услуга',{exact:true}).locator('option').evaluateAll(options=>options.map(option=>option.value));assert.ok(values.includes(group.id));assert.ok(!values.includes(priced.id)&&!values.includes(leaf.id));assert.equal(await dialog.getByLabel('Родительская услуга',{exact:true}).getByText(/FOREIGN/).count(),0);
   await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
   // A legacy service without a code allows typing the complete new code before saving.
   if(width===390){await page.getByRole('region',{name:'Уборка',exact:true}).getByRole('button',{name:'Изменить',exact:true}).click();dialog=page.getByRole('dialog',{name:'Редактирование · Услуги',exact:true});await dialog.getByLabel('Код услуги',{exact:true}).fill('LEGACY-1');await dialog.getByLabel('Код услуги',{exact:true}).fill('LEGACY-CLEAN');assert.equal(await dialog.getByLabel('Код услуги',{exact:true}).evaluate(el=>el.readOnly),false);await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(f.db.getById('service_catalog',legacy.id).code,'LEGACY-CLEAN');}
   await page.goto(`${origin}/?tab=expenses`);await page.getByRole('button',{name:'Добавить запись',exact:true}).click();dialog=page.getByRole('dialog',{name:'Новая запись · Расходы',exact:true});await dialog.waitFor();
   const expenseName=`Выезд подрядчика ${width}`;await dialog.getByLabel('Название *',{exact:true}).fill(expenseName);await dialog.getByLabel('Сумма, ₽ *',{exact:true}).fill('1250.5');await dialog.getByLabel('Дата расхода *',{exact:true}).fill('2026-12-03');await dialog.getByLabel('Услуга',{exact:true}).selectOption(priced.id);await dialog.getByLabel('Статья затрат',{exact:true}).fill('Техническое обслуживание');await dialog.getByLabel('Месяц учёта',{exact:true}).fill('2026-11');await settle(dialog);await page.screenshot({path:path.join(directory,`expense-form-${width}.png`)});await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();await dialog.waitFor({state:'hidden'});
   assert.equal(writes.at(-1).body.serviceId,priced.id);assert.equal(writes.at(-1).body.costArticle,'Техническое обслуживание');assert.equal(writes.at(-1).body.period,'2026-11');assert.equal(writes.at(-1).body.amount,1250.5);
   card=page.getByRole('region',{name:expenseName,exact:true});await card.getByText('ноябрь 2026 г.',{exact:true}).waitFor();await card.getByRole('button',{name:'Изменить',exact:true}).click();dialog=page.getByRole('dialog',{name:'Редактирование · Расходы',exact:true});await dialog.getByLabel('Услуга',{exact:true}).selectOption('');await dialog.getByLabel('Статья затрат',{exact:true}).fill('');await dialog.getByLabel('Месяц учёта',{exact:true}).fill('');await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(writes.at(-1).body.serviceId,null);assert.equal(writes.at(-1).body.period,null);assert.equal(writes.at(-1).body.costArticle,null);
   await page.goto(`${origin}/?tab=work`);await page.getByLabel('Услуга для распределения затрат',{exact:true}).locator(`option[value="${analytic.id}"]`).waitFor({state:'attached'});
   await page.getByLabel('Работа / использованные материалы *',{exact:true}).fill(`Проверка ${width}`);await page.getByLabel('Трудозатраты, ч',{exact:true}).fill('1.5');await page.getByLabel('Стоимость ТМЦ, ₽',{exact:true}).fill('25');await page.getByLabel('Услуга для распределения затрат',{exact:true}).selectOption(analytic.id);await page.getByRole('button',{name:'Добавить работу',exact:true}).click();
   await page.getByText(`Проверка ${width}`,{exact:false}).waitFor();const log=f.db.getById('tickets',created.id).work_logs.at(-1);assert.equal(log.serviceId,analytic.id);assert.equal(log.rateServiceId,priced.id);assert.equal(log.hourlyRate,100);assert.equal(log.cost,175);assert.equal(Object.hasOwn(writes.at(-1).body,'rateServiceId'),false);assert.equal(Object.hasOwn(writes.at(-1).body,'hourlyRate'),false);
   await page.screenshot({path:path.join(directory,`work-allocation-${width}.png`),fullPage:true});
   await page.goto(`${origin}/?tab=plans`);await page.getByRole('button',{name:'Добавить запись',exact:true}).click();dialog=page.getByRole('dialog',{name:'Новая запись · ППР',exact:true});await dialog.waitFor();
   const planName=`Осмотр по графику ${width}`;await dialog.getByLabel('Название *',{exact:true}).fill(planName);await dialog.getByRole('combobox',{name:/^Помещение/}).selectOption(f.unit.id);await dialog.getByLabel('Услуга ППР',{exact:true}).selectOption(priced.id);await dialog.getByLabel('Год плана *',{exact:true}).fill('2030');await dialog.getByLabel('Следующее выполнение *',{exact:true}).fill('2030-01-01');await dialog.getByLabel('Последняя дата графика',{exact:true}).fill('2030-12-31');await dialog.getByLabel('Чек-лист: один пункт на строку *',{exact:true}).fill('Осмотреть фильтр');
   await dialog.getByLabel('Услуга ППР',{exact:true}).scrollIntoViewIfNeeded();await settle(dialog);await page.screenshot({path:path.join(directory,`ppr-service-form-${width}.png`)});await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(writes.at(-1).body.serviceId,priced.id);
   card=page.getByRole('region',{name:planName,exact:true});await card.locator('dl').getByText('VENT · Осмотр вентиляции',{exact:true}).waitFor();await card.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(directory,`ppr-service-card-${width}.png`)});await card.getByRole('button',{name:'Изменить',exact:true}).click();dialog=page.getByRole('dialog',{name:'Редактирование · ППР',exact:true});assert.equal(await dialog.getByLabel('Услуга ППР',{exact:true}).inputValue(),priced.id);await dialog.getByLabel('Услуга ППР',{exact:true}).selectOption('');await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(writes.at(-1).body.serviceId,null);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),'No horizontal overflow');assert.deepEqual(errors,[]);
  }finally{await page.close();}
 });
 console.log(`Retained local service analytics captures: ${directory}`);
});
