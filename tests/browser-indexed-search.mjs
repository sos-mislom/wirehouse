import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {build} from 'vite';
import {chromium} from 'playwright';
import {fixture} from './fixtures.mjs';
import {startBusinessHttp} from './postgres/http-fixture.mjs';
import {createFixtureAccessToken} from './session-fixtures.mjs';
import {saveOperation} from '../apps/api/src/operations.js';

test('Existing manager registers search real scoped SQL IDs, preserve other filters, and distinguish offline from denied access',{timeout:210000},async(t)=>{
 if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
 const f=fixture();t.after(f.cleanup);
 f.db.getById('properties',f.property.id).name='Склад Ёлка';
 f.db.getById('tenants',f.tenant.id).name='ЯнтарьКварц';
 const service=saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name:'Осмотр освещения',active:true,paid:false});
 const ticket=f.db.createTicket({unitId:f.unit.id,tenantId:f.tenant.id,leaseId:f.lease.id,createdBy:f.manager.id,assignedTo:f.worker.id,category:'other',priority:'medium',serviceId:service.id,sourceChannel:'phone',slaDueAt:new Date(Date.now()-86400000).toISOString(),title:'Ёлка и фонарь у входа',description:'Осмотреть территорию'});
 f.db.createTicket({unitId:f.otherUnit.id,createdBy:f.admin.id,category:'other',priority:'medium',title:'Ёлка чужого объекта',description:'Другой объект'});
 const {base:api,call,secret}=await startBusinessHttp(t,f);
 const overview=(await call('/api/dashboard/overview',f.manager)).body,tickets=(await call('/api/tickets',f.manager)).body.items,user=(await call('/api/auth/me',f.manager)).body.user;
 assert.equal(tickets.length,1);assert.equal(tickets[0].id,ticket.id);
 const seed={overview,tickets,operations:(await call('/api/operations',f.manager)).body,session:{token:createFixtureAccessToken({sub:f.manager.id,role:f.manager.role},secret),user:{...user,permissions:user.permissions.filter(p=>p!=='services.write')}},propertyId:f.property.id};
 const dir=fs.mkdtempSync(path.resolve('.local/indexed-search-browser-'));fs.mkdirSync(path.join(dir,'screens'));
 fs.writeFileSync(path.join(dir,'index.html'),'<!doctype html><html lang="ru"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
 const context=path.join(dir,'workspace.jsx');
 fs.writeFileSync(context,`import React,{createContext,useContext}from'react';import{useWorkspaceState}from'../../apps/web/src/state/useWorkspaceState.ts';import{useWorkspaceView}from'../../apps/web/src/state/useWorkspaceView.ts';const C=globalThis.__indexedSearchFixture??(globalThis.__indexedSearchFixture=createContext(null)),seed=${JSON.stringify(seed)};export function FixtureProvider({children}){const s=useWorkspaceState(),state={...s,session:seed.session,overview:seed.overview,tickets:seed.tickets,operations:seed.operations,ticketView:'table',selectedPropertyId:s.selectedPropertyId||seed.propertyId},view=useWorkspaceView(state);return<C.Provider value={{...state,...view,openTicketDetail:id=>globalThis.openedTicket=id,openTenantDetail:id=>globalThis.openedTenant=id,handleManagerPropertySelect:id=>s.setSelectedPropertyId(id),openManagerTenantEdit:()=>{},cancelAdminEdit:()=>{},handleDelete:()=>{}}}>{children}</C.Provider>}export const useWorkspace=()=>useContext(C);`);
 fs.writeFileSync(path.join(dir,'entry.jsx'),`import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';import{FixtureProvider,useWorkspace}from'./workspace.jsx';import{RealtimeProvider}from'../../apps/web/src/realtime/RealtimeContext.tsx';import{ManagerTickets}from'../../apps/web/src/features/tickets/ManagerTickets.tsx';import{ManagerTenants}from'../../apps/web/src/features/tenants/ManagerTenants.tsx';import{PropertySearch}from'../../apps/web/src/features/portfolio/PropertySearch.tsx';import{SidePanelPlacementProvider}from'../../apps/web/src/ui/SidePanel.tsx';import{Button}from'../../apps/web/src/ui/index.tsx';import'../../apps/web/src/styles.css';function View(){const c=useWorkspace(),[mode,setMode]=useState('tickets'),[compact,setCompact]=useState(innerWidth<=1080);useEffect(()=>{const q=matchMedia('(max-width:1080px)'),change=()=>setCompact(q.matches);q.addEventListener('change',change);return()=>q.removeEventListener('change',change)},[]);return<SidePanelPlacementProvider value={compact?'bottom':'side'}><main style={{padding:16,maxWidth:1200,margin:'auto'}}><nav aria-label='Сценарии проверки' style={{display:'flex',gap:8,marginBottom:16}}><Button onClick={()=>setMode('tickets')}>Реестр заявок</Button><Button onClick={()=>setMode('tenants')}>Арендаторы</Button><PropertySearch token={c.session.token} properties={c.propertyOperations} onSelect={id=>globalThis.openedProperty=id}/></nav>{mode==='tickets'?<ManagerTickets/>:<ManagerTenants/>}</main></SidePanelPlacementProvider>}createRoot(document.getElementById('root')).render(<RealtimeProvider><FixtureProvider><View/></FixtureProvider></RealtimeProvider>);`);
 await build({root:dir,configFile:false,logLevel:'silent',define:{'import.meta.env.VITE_WAREHOUSE_API_BASE_URL':JSON.stringify(api)},plugins:[{name:'search-fixture-context',enforce:'pre',resolveId(source){if(source.endsWith('/app/WorkspaceContext'))return context.replaceAll('\\','/');}}],build:{outDir:path.join(dir,'dist')}});
 const root=path.join(dir,'dist'),server=http.createServer((req,res)=>{const file=path.resolve(root,new URL(req.url,'http://fixture').pathname.slice(1)||'index.html');if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(file));}).listen(0,'127.0.0.1');await once(server,'listening');
 const browser=await chromium.launch();t.after(async()=>{await browser.close();await new Promise(r=>server.close(r));});
 const page=await browser.newPage({locale:'ru-RU',viewport:{width:390,height:960}}),errors=[],requests=[],replies=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/search'))requests.push(new URL(r.url()).searchParams.toString());});
 page.on('response',r=>{if(new URL(r.url()).pathname.endsWith('/search'))replies.push({query:new URL(r.url()).searchParams.toString(),status:r.status()});});
 const settle=()=>page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
 try{await page.goto(`http://127.0.0.1:${server.address().port}`);
 const search=page.getByRole('searchbox',{name:'Поиск по номеру, тексту, помещению, заявителю'});
 for(const query of ['ЕЛКА','ёлка','Ёл']){const response=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/search')&&new URL(r.url()).searchParams.get('q')===query&&r.ok());await search.fill(query);await response;await page.waitForFunction(()=>document.querySelector('[aria-busy="true"]')===null);assert.equal(await page.locator('tbody tr').count(),1);assert.ok((await page.locator('tbody').innerText()).includes(ticket.title));}
 // Status filtering remains independent from the server's search projection.
 await page.getByLabel('Статус заявки',{exact:true}).selectOption('closed');assert.equal(await page.locator('tbody tr').count(),0);
 await page.getByLabel('Статус заявки',{exact:true}).selectOption('all');assert.equal(await page.locator('tbody tr').count(),1);
 await page.getByRole('button',{name:'Фильтры заявок',exact:true}).click();const advanced=page.getByRole('dialog').last();
 for(const [label,value]of [['Объект',f.property.id],['Контрагент',f.tenant.id],['Услуга',service.id],['Приоритет','medium'],['Исполнитель',f.worker.id],['Источник','phone'],['Помещение',f.unit.id],['Заявитель',f.manager.id],['Категория','other']])await advanced.getByLabel(label,{exact:true}).selectOption(value);
 await advanced.getByLabel('Только просроченные',{exact:true}).check();
 for(const width of [320,1440]){await page.setViewportSize({width,height:960});await settle();await page.screenshot({path:path.join(dir,'screens',`advanced-filters-${width}.png`),fullPage:true});}
 await advanced.getByRole('button',{name:'Готово',exact:true}).click();assert.equal(await page.locator('tbody tr').count(),1);
 await page.getByRole('button',{name:'Фильтры заявок',exact:true}).click();await advanced.getByLabel('Приоритет',{exact:true}).selectOption('urgent');await advanced.getByRole('button',{name:'Готово',exact:true}).click();assert.equal(await page.locator('tbody tr').count(),0);
 await page.getByRole('button',{name:'Сбросить фильтры',exact:true}).click();await search.fill('Ёл');await page.waitForFunction(()=>document.querySelectorAll('tbody tr').length===1&&!document.querySelector('[aria-busy="true"]'));
 for(const width of [320,360,390,768,1440]){await page.setViewportSize({width,height:960});await settle();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));if(width<=390){const boxes=await page.locator('.ticket-filter-bar').evaluate(el=>{const b=s=>{const r=el.querySelector(s).getBoundingClientRect();return{x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width}};return{search:b('.filter-search'),actions:b('.filter-bar-actions'),status:b('.ticket-status-filter')};});assert.ok(boxes.actions.y>=boxes.search.bottom,JSON.stringify(boxes));assert.ok(boxes.actions.x>=boxes.status.right,JSON.stringify(boxes));}await page.screenshot({path:path.join(dir,'screens',`tickets-${width}.png`),fullPage:true});}
 // A query not previously cached may use only the already authorized visible
 // rows offline. A server denial must evict the result instead of using them.
 await page.route('**/search?**',route=>{const q=new URL(route.request().url()).searchParams.get('q');if(q==='фон')return route.abort('internetdisconnected');if(q==='осмотр')return route.fulfill({status:403,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify({error:'Нет доступа к этому поиску',code:'SEARCH_FORBIDDEN'})});return route.continue();});
 await search.fill('фон');await page.waitForFunction(()=>document.querySelector('[role="alert"]')?.textContent);assert.equal(await page.locator('tbody tr').count(),1);
 await search.fill('осмотр');await page.waitForFunction(()=>document.querySelector('[role="alert"]')?.textContent?.includes('Нет доступа'));assert.equal(await page.locator('tbody tr').count(),0);
 await page.unroute('**/search?**');await search.fill('ЕЛКА');await page.waitForFunction(()=>document.querySelectorAll('tbody tr').length===1&&!document.querySelector('[aria-busy="true"]'));
 await page.getByRole('button',{name:'Арендаторы',exact:true}).click();const parties=page.getByRole('searchbox',{name:'Поиск арендаторов'});
 await parties.fill('ЯНТАРЬКВАРЦ');await page.waitForFunction(()=>document.querySelector('[aria-busy="true"]')===null&&document.querySelector('tbody')?.textContent?.includes('ЯнтарьКварц'));
 assert.equal(await page.locator('tbody tr').count(),1);
 for(const width of [320,390,1440]){await page.setViewportSize({width,height:960});await settle();await page.screenshot({path:path.join(dir,'screens',`tenants-${width}.png`),fullPage:true});}
 await page.getByRole('button',{name:'Найти объект',exact:true}).click();const dialog=page.getByRole('dialog').last();await dialog.getByRole('searchbox',{name:'Поиск объектов'}).fill('ЕЛКА');await page.waitForFunction(()=>document.querySelector('[role="dialog"] tbody')?.textContent?.includes('Склад Ёлка')&&!document.querySelector('[role="dialog"] [aria-busy="true"]'));
 for(const width of [320,390,1440]){await page.setViewportSize({width,height:960});await settle();await page.screenshot({path:path.join(dir,'screens',`properties-${width}.png`),fullPage:true});}
 await dialog.getByText('Склад Ёлка',{exact:true}).click();assert.equal(await page.evaluate(()=>globalThis.openedProperty),f.property.id);
 assert.deepEqual(errors,[]);assert.ok(requests.some(q=>q.includes('kind=tickets')));assert.ok(requests.some(q=>q.includes('kind=tenants')));assert.ok(requests.some(q=>q.includes('kind=properties')));
 fs.writeFileSync(path.join(dir,'result.private.json'),JSON.stringify({passed:true,scope:'Actual manager source registers/view hook + property chooser with isolated PostgreSQL HTTP; online/offline403 separation; no full-shell/native acceptance claim',widths:[320,360,390,768,1440],screens:fs.readdirSync(path.join(dir,'screens')),requests,replies,pageErrors:errors},null,2));console.log('Evidence directory: '+dir);
 }catch(error){await page.screenshot({path:path.join(dir,'failure.png'),fullPage:true});fs.writeFileSync(path.join(dir,'failure.private.json'),JSON.stringify({passed:false,error:error.message,requests,replies,pageErrors:errors,body:await page.locator('body').innerText()},null,2));console.log('Failure evidence directory: '+dir);throw error;}
});
