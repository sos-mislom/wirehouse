import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {build} from 'vite';
import {chromium} from 'playwright';

test('Object/building polygons open the actual unit card through existing navigation, with keyboard, access and editor guards',{timeout:120000},async t=>{
 const root=path.resolve('.local/plan-unit-navigation-ui');fs.mkdirSync(root,{recursive:true});const directory=fs.mkdtempSync(path.join(root,'run-')),dist=path.join(directory,'dist');
 let server,browser;const requests=[];
 t.after(async()=>{await browser?.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}});
 const property={id:'property',name:'Склад Северный',address:'ул. Складская, 10',warehouseClass:'A',occupancy:50,openTicketCount:0};
 const units=[{id:'unit-101',propertyId:'property',propertyName:property.name,number:'101',type:'office',area:100,floor:1,floorId:'floor-1',status:'occupied',tenantName:'Северная логистика',ceilingHeight:4,temperatureRegime:'Тёплый'},{id:'unit-102',propertyId:'property',propertyName:property.name,number:'102',type:'warehouse',area:80,floor:1,floorId:'floor-1',status:'vacant',tenantName:null,ceilingHeight:6,temperatureRegime:'Холодный'}];
 const structure={buildings:[{id:'building',propertyId:'property',name:'А'}],entrances:[{id:'entrance',propertyId:'property',buildingId:'building',name:'1'}],floors:[{id:'floor-1',propertyId:'property',entranceId:'entrance',number:1,name:'Этаж 1'}]};
 const geometry=[
  {id:'outline',type:'polyline',layer:'Стены',label:'Контур здания',points:[{x:-10,y:-10},{x:310,y:-10},{x:310,y:160},{x:-10,y:160},{x:-10,y:-10}]},
  {id:'room-101',type:'polygon',layer:'Помещения',unitId:'unit-101',label:'Помещение 101',points:[{x:0,y:0},{x:140,y:0},{x:140,y:100},{x:0,y:100}]},
  {id:'room-102',type:'polygon',layer:'Помещения',unitId:'unit-102',label:'Помещение 102',points:[{x:160,y:0},{x:300,y:0},{x:300,y:100},{x:160,y:100}]},
  {id:'unavailable',type:'polygon',layer:'Резерв',unitId:'unavailable-unit',label:'Резерв',points:[{x:0,y:120},{x:80,y:120},{x:80,y:150},{x:0,y:150}]},
 ];
 const plans=[
  {id:'site',name:'Генплан Северный',kind:'site',buildingId:null,floorId:null},
  {id:'building-plan',name:'Корпус А',kind:'building',buildingId:'building',floorId:null},
  {id:'floor',name:'Первый этаж',kind:'floor',buildingId:'building',floorId:'floor-1'},
 ].map(plan=>({...plan,propertyId:'property',version:1,isDefault:false,image:'',sourceName:'warehouse.dxf',geometry,layers:['Стены','Помещения','Резерв'],markers:[],updatedAt:'2026-12-03T10:00:00Z'}));
 const metadata=plan=>{const{geometry,image,layers,markers,sourceName,...rest}=plan;return{...rest,hasImage:false,thumbnailAvailable:true,truncated:false,geometryCounts:{shapes:geometry.length,points:geometry.reduce((n,shape)=>n+shape.points.length,0)}};};
 server=http.createServer((request,response)=>{
  const url=new URL(request.url,'http://127.0.0.1'),pathname=url.pathname.replace(/^\/api\/v1\//,'/api/');
  if(pathname.startsWith('/api/')){
   requests.push({path:pathname+url.search,method:request.method});response.setHeader('Content-Type','application/json');
   if(request.headers.authorization!=='Bearer isolated-unit-plan-token'){response.writeHead(401);response.end(JSON.stringify({error:'Требуется вход'}));return;}
   if(pathname==='/api/floorplans'){
    const list=url.searchParams.has('unitId')?[plans[2],plans[0]]:url.searchParams.get('buildingId')?[plans[1],plans[2]]:plans;
    response.end(JSON.stringify({items:list.map(metadata)}));return;
   }
   if(pathname==='/api/structure'){response.end(JSON.stringify(structure));return;}
   if(pathname==='/api/operations'){response.end(JSON.stringify({floorplans:plans}));return;}
   const full=pathname.match(/^\/api\/floorplans\/([a-z0-9-]+)\/full$/);
   if(full){response.end(JSON.stringify({item:plans.find(plan=>plan.id===full[1])}));return;}
   if(pathname.endsWith('/thumbnail.svg')){response.setHeader('Content-Type','image/svg+xml');response.end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect x="16" y="16" width="132" height="148" fill="#eef5f2" stroke="#00856b"/><rect x="168" y="16" width="136" height="148" fill="#f2f5fa" stroke="#667085"/><text x="64" y="96">101</text><text x="224" y="96">102</text></svg>');return;}
   response.writeHead(404);response.end(JSON.stringify({error:'Unexpected fixture API'}));return;
  }
  if(pathname==='/favicon.ico'){response.writeHead(204).end();return;}
  const file=path.resolve(dist,'.'+pathname),chosen=file===dist?path.join(dist,'index.html'):file;
  if(!chosen.startsWith(dist+path.sep)||!fs.existsSync(chosen)||!fs.statSync(chosen).isFile()){response.writeHead(404).end();return;}
  response.setHeader('Content-Type',chosen.endsWith('.js')?'text/javascript':chosen.endsWith('.css')?'text/css':'text/html');response.end(fs.readFileSync(chosen));
 });server.listen(0,'127.0.0.1');await once(server,'listening');const origin=`http://127.0.0.1:${server.address().port}`;
 fs.writeFileSync(path.join(directory,'index.html'),'<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
 const workspace=path.join(directory,'workspace.jsx').replaceAll('\\','/');
 fs.writeFileSync(workspace,"import{createContext,useContext}from'react';const Context=createContext(null);export const Scope=Context.Provider;export function useWorkspace(){return useContext(Context)}");
 fs.writeFileSync(path.join(directory,'entry.jsx'),`import React,{useState}from'react';import{createRoot}from'react-dom/client';import{ManagerObjects}from'../../../apps/web/src/features/portfolio/ManagerObjects.tsx';import{ManagerUnitDetail}from'../../../apps/web/src/features/portfolio/ManagerUnitDetail.tsx';import{useNavigationActions}from'../../../apps/web/src/state/actions/navigation.ts';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import{SidePanelPlacementProvider}from'../../../apps/web/src/ui/SidePanel.tsx';import{Scope}from'./workspace.jsx';import{copy}from'../../../apps/web/src/projectData';import'../../../apps/web/src/styles.css';const noop=()=>{};window.unitNavigation=[];
 const property=${JSON.stringify(property)},initialUnits=${JSON.stringify(units)},readOnly=new URLSearchParams(location.search).has('read-only');
 function Harness(){const[managerScreen,setManagerScreen]=useState('objects'),[selectedPropertyId,setSelectedPropertyId]=useState('property'),[selectedUnitId,setSelectedUnitId]=useState(''),[overview,setOverview]=useState({properties:[property],units:initialUnits,leases:[]});const session={token:'isolated-unit-plan-token',user:{id:'manager',role:'manager',permissions:['workspace.read',...(readOnly?[]:['plans.write'])]}};const actions=useNavigationActions({selectedSection:'portfolio',setSelectedSection:noop,selectedPropertyId,setSelectedPropertyId,setManagerScreen,managerScreen,ticketFrom:'objects',setTicketFrom:noop,overview,setOverview,setSelectedTenantId:noop,setTenantDetailTab:noop,setSelectedUnitId,setSelectedTicketId:noop,setServiceRecordId:noop,setReadingNotification:noop,setAccountingNotification:noop,setDocumentNotification:noop,setAnnouncementNotification:noop,setHandoverNotification:noop,setTicketNotification:noop,setOperationsRoute:noop,isManagerShell:true,session,setError:noop,refreshWorkspace:async()=>{}});const context={...actions,session,overview,tickets:[],operations:{equipment:[]},setManagerScreen,selectedPropertyId,selectedProperty:property,propertyOperations:[property],selectedPropertySnapshot:null,selectedUnit:overview.units.find(unit=>unit.id===selectedUnitId),selectedUnitLeases:[],selectedUnitTickets:[],openUnitDetail:id=>{window.unitNavigation.push(id);actions.openUnitDetail(id);},managerUi:{back:'Назад',titles:{objects:'Объекты',unitDetail:'Помещение'},leaseHistory:'Договоры',linkedTickets:'Заявки'},locale:'ru',t:copy.ru,canManagePortfolio:false,canDeletePortfolioItems:false,cancelAdminEdit:noop,setAdminPanel:noop,openManagerPropertyEdit:noop,downloadUnitExport:noop,unitExportLabel:'Скачать паспорт',openManagerUnitEdit:noop,adminEditLabel:'Изменить',handleDelete:noop};return <Scope value={context}><main style={{padding:16,maxWidth:1280,margin:'auto',minWidth:0}}><button onClick={()=>setManagerScreen('objects')}>К объекту</button>{readOnly&&<button onClick={()=>setOverview(value=>({...value,units:value.units.filter(unit=>unit.id!=='unit-101')}))}>Обновить доступные помещения</button>}{managerScreen==='unit-detail'?<ManagerUnitDetail/>:<ManagerObjects/>}</main></Scope>};createRoot(document.getElementById('root')).render(<RealtimeProvider><SidePanelPlacementProvider value={matchMedia('(max-width:1080px)').matches?'bottom':'side'}><Harness/></SidePanelPlacementProvider></RealtimeProvider>);`);
 await build({root:directory,configFile:false,logLevel:'silent',worker:{format:'es'},esbuild:{jsx:'automatic'},plugins:[{name:'plan-navigation-context',enforce:'pre',resolveId(source){if(/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source))return workspace;}}],define:{'import.meta.env.VITE_WAREHOUSE_API_BASE_URL':JSON.stringify(origin)},build:{outDir:dist}});
 browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
 const settle=async page=>page.evaluate(async()=>{await document.fonts.ready;await Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{})));await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
 const polygon=(panel,number)=>panel.locator(`polygon[aria-label="Помещение ${number}"]`);
 for(const width of [390,1440])await t.test(`${width}px polygon click/Enter/Space, full unit cards, same-room no-loop and editor selection`,async()=>{
  const context=await browser.newContext({viewport:{width,height:900},locale:'ru-RU'}),page=await context.newPage();page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
  try{
   await page.goto(origin);await page.getByRole('region',{name:'План здания',exact:true}).getByRole('button',{name:'Открыть план здания: Генплан Северный',exact:true}).click();let panel=page.getByRole('dialog',{name:'Генплан',exact:true});await polygon(panel,101).waitFor();await settle(page);
   const canvas=panel.locator('.plan-canvas'),initial=await canvas.getAttribute('viewBox');await panel.getByRole('button',{name:'Увеличить план',exact:true}).click();assert.notEqual(await canvas.getAttribute('viewBox'),initial,'Zoom still changes the view');await panel.getByRole('button',{name:'Показать план целиком',exact:true}).click();
   const box=await polygon(panel,101).boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+24,box.y+box.height/2+12,{steps:5});await page.mouse.up();assert.deepEqual(await page.evaluate(()=>window.unitNavigation),[],'Dragging a polygon pans instead of opening a unit');
   await panel.getByRole('button',{name:'Резерв',exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.unitNavigation),[],'Geometry outside the authorized unit list cannot navigate');
   const outline=panel.getByRole('button',{name:'Контур здания',exact:true});await outline.focus();await outline.press(' ');assert.deepEqual(await page.evaluate(()=>window.unitNavigation),[],'An unbound outline still selects');
   await settle(page);await page.screenshot({path:path.join(directory,`object-polygon-${width}.png`)});
   await polygon(panel,101).click();await page.getByRole('heading',{name:'Склад Северный · 101',exact:true}).waitFor();assert.equal(await page.getByRole('dialog').count(),0);assert.deepEqual(await page.evaluate(()=>window.unitNavigation),['unit-101']);await settle(page);await page.screenshot({path:path.join(directory,`full-unit-101-${width}.png`)});
   const roomCard=page.getByRole('region',{name:'План помещения',exact:true});await roomCard.getByRole('button',{name:'Открыть план помещения: Первый этаж',exact:true}).click();panel=page.getByRole('dialog',{name:'План этажа',exact:true});await panel.getByText('Северная логистика',{exact:true}).waitFor();
   const current=polygon(panel,101);await current.focus();await current.press('Enter');await current.press(' ');assert.deepEqual(await page.evaluate(()=>window.unitNavigation),['unit-101'],'Current card does not reopen itself');assert.equal(await page.getByRole('dialog',{name:'План этажа',exact:true}).count(),1);await settle(page);await page.screenshot({path:path.join(directory,`current-room-selected-${width}.png`)});
   await polygon(panel,102).focus();await polygon(panel,102).press('Enter');await page.getByRole('heading',{name:'Склад Северный · 102',exact:true}).waitFor();assert.deepEqual(await page.evaluate(()=>window.unitNavigation),['unit-101','unit-102']);
   await page.getByRole('button',{name:'К объекту',exact:true}).click();await page.getByRole('tab',{name:'Структура',exact:true}).click();const building=page.getByRole('region',{name:'План корпуса',exact:true});await building.getByRole('button',{name:'Открыть план корпуса: Корпус А',exact:true}).click();panel=page.getByRole('dialog',{name:'План корпуса',exact:true});await polygon(panel,101).focus();await polygon(panel,101).press(' ');await page.getByRole('heading',{name:'Склад Северный · 101',exact:true}).waitFor();assert.deepEqual(await page.evaluate(()=>window.unitNavigation),['unit-101','unit-102','unit-101']);
   await page.getByRole('button',{name:'К объекту',exact:true}).click();await page.getByRole('tab',{name:'Обзор',exact:true}).click();await page.getByRole('region',{name:'План здания',exact:true}).getByRole('button',{name:'Открыть план здания: Генплан Северный',exact:true}).click();panel=page.getByRole('dialog',{name:'Генплан',exact:true});await panel.getByRole('button',{name:'Редактировать план',exact:true}).click();const editor=page.locator('.plan-editor');await editor.locator('polygon[aria-label="Помещение 101"]').waitFor();
   await editor.locator('polygon[aria-label="Помещение 101"]').focus();await editor.locator('polygon[aria-label="Помещение 101"]').press('Enter');assert.deepEqual(await page.evaluate(()=>window.unitNavigation),['unit-101','unit-102','unit-101'],'Editor still selects without automatic navigation');await editor.getByRole('button',{name:'Править вершины',exact:true}).click();const vertex=editor.getByRole('button',{name:'Вершина 1',exact:true});await vertex.focus();const before=await vertex.getAttribute('cx');await vertex.press('ArrowRight');assert.notEqual(await vertex.getAttribute('cx'),before,'Existing keyboard vertex editing remains functional');assert.equal(await editor.locator('.plan-quick-save').isEnabled(),true);await settle(page);await page.screenshot({path:path.join(directory,`editor-selection-${width}.png`)});
   await editor.getByRole('tab',{name:'Элемент',exact:true}).click();
   const layer=editor.getByRole('combobox',{name:/^Слой элемента/});
   await layer.selectOption({label:'Пожарные зоны'});
   assert.equal(await layer.inputValue(),'Пожарные зоны');
   assert.equal(await polygon(editor,101).count(),1);assert.equal(await polygon(editor,102).count(),1);
   await settle(page);await page.screenshot({path:path.join(directory,`fire-layer-assigned-${width}.png`)});
   await editor.getByRole('tab',{name:/^Слои/}).click();
   const fire=editor.getByRole('checkbox',{name:'Пожарные зоны',exact:true});
   const rooms=editor.getByRole('checkbox',{name:'Помещения',exact:true});
   assert.equal(await fire.isChecked(),true);assert.equal(await rooms.isChecked(),true);
   await fire.uncheck();assert.equal(await polygon(editor,101).count(),0);
   assert.equal(await polygon(editor,102).count(),1);assert.equal(await rooms.isChecked(),true);
   await settle(page);await page.screenshot({path:path.join(directory,`fire-layer-hidden-${width}.png`)});
   await fire.check();assert.equal(await polygon(editor,101).count(),1);
   await rooms.uncheck();assert.equal(await polygon(editor,102).count(),0);assert.equal(await polygon(editor,101).count(),1);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),'No horizontal overflow');assert.deepEqual(errors,[]);
  }finally{await context.close();}
 });
 await t.test('Read-only staff can navigate an allowed room, cannot open a newly removed room and gains no edit controls',async()=>{
  const context=await browser.newContext({viewport:{width:390,height:900},locale:'ru-RU'}),page=await context.newPage();page.setDefaultTimeout(10000);
  try{
   await page.goto(origin+'/?read-only');await page.getByRole('region',{name:'План здания',exact:true}).getByRole('button',{name:'Открыть план здания: Генплан Северный',exact:true}).click();let panel=page.getByRole('dialog',{name:'Генплан',exact:true});await polygon(panel,101).waitFor();assert.equal(await panel.getByRole('button',{name:'Редактировать план',exact:true}).count(),0);
   // Simulate the current workspace receiving an authorized-unit set after revocation.
   await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});await page.getByRole('button',{name:'Обновить доступные помещения',exact:true}).click();await page.getByRole('region',{name:'План здания',exact:true}).getByRole('button',{name:'Открыть план здания: Генплан Северный',exact:true}).click();panel=page.getByRole('dialog',{name:'Генплан',exact:true});await polygon(panel,101).click();assert.deepEqual(await page.evaluate(()=>window.unitNavigation),[]);await polygon(panel,102).focus();await polygon(panel,102).press('Enter');await page.getByRole('heading',{name:'Склад Северный · 102',exact:true}).waitFor();assert.deepEqual(await page.evaluate(()=>window.unitNavigation),['unit-102']);
  }finally{await context.close();}
 });
 assert.ok(requests.every(request=>request.method==='GET'),'Navigation and editor selection make no API mutations');console.log(`Retained local plan navigation captures: ${directory}`);
});
