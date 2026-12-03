import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {build} from 'vite';
import {chromium} from 'playwright';
import {handoverFixture} from './handover-fixture.mjs';
import {createHandoverRoutes} from '../apps/api/src/routes/handover.js';
import {createDocumentsRegistryRoutes} from '../apps/api/src/routes/documents-registry.js';

test('Manager creates a real inspection PDF and manager/invited worker view it inline on phone and desktop',{timeout:120000},async t=>{
 const f=handoverFixture(t),item=f.plan({participantIds:[f.manager.id,f.worker.id]}).item,actors={manager:f.manager,worker:f.worker,tenant:f.tenantUser};
 const root=path.resolve('.local/handover-protocol-ui');fs.mkdirSync(root,{recursive:true});const directory=fs.mkdtempSync(path.join(root,'run-')),dist=path.join(directory,'dist');
 const files=new Map(),fileStorage={keyFor:(kind,name)=>kind+'/'+name,exists:async({key})=>files.has(key),put:async({key,content})=>files.set(key,content),get:async({key})=>files.get(key),delete:async({key})=>files.delete(key)};
 const json=(response,status,body)=>{response.writeHead(status,{'Content-Type':'application/json'});response.end(JSON.stringify(body));};
 const deps={db:f.db,requireAuth:request=>{const actor=actors[(request.headers.authorization??'').replace('Bearer fixture-','')];return actor&&{...actor,authSessionId:'fixture-'+actor.id};},ok:(response,body)=>json(response,200,body),json,fileStorage};
 const handovers=createHandoverRoutes(deps),documents=createDocumentsRegistryRoutes({...deps,sanitizeFilename:path.basename,documentAccessSecret:crypto.randomBytes(32).toString('hex'),isSessionActive:async({userId,sessionId})=>sessionId==='fixture-'+userId});
 let server,browser;t.after(async()=>{await browser?.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}});
 server=http.createServer(async(request,response)=>{
  try{
   const url=new URL(request.url,'http://127.0.0.1');if(await handovers(request,response,url)||await documents(request,response,url))return;
   const file=path.resolve(dist,'.'+(url.pathname==='/'?'/index.html':url.pathname));if(!file.startsWith(dist+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){response.writeHead(404).end();return;}
   response.setHeader('Content-Type',/\.m?js$/.test(file)?'text/javascript':file.endsWith('.css')?'text/css':'text/html');response.end(fs.readFileSync(file));
  }catch(error){json(response,500,{error:error.message});}
 });server.listen(0,'127.0.0.1');await once(server,'listening');const origin=`http://127.0.0.1:${server.address().port}`;
 fs.writeFileSync(path.join(directory,'index.html'),'<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
 const context=path.join(directory,'context.jsx').replaceAll('\\','/');
 const cases=Object.fromEntries(Object.entries(actors).map(([role,actor])=>[role,{session:{token:'fixture-'+role,user:{id:actor.id,role,permissions:actor.permissions}},overview:{leases:[{id:f.lease.id,contractNumber:f.lease.contract_number,propertyName:f.property.name,unitNumber:f.unit.number}],units:[{id:f.unit.id,number:f.unit.number}]}}]));
 fs.writeFileSync(context,`const cases=${JSON.stringify(cases)};export function useWorkspace(){return cases[new URLSearchParams(location.search).get('role')||'manager'];}`);
 fs.writeFileSync(path.join(directory,'entry.jsx'),`import React from'react';import{createRoot}from'react-dom/client';import{HandoverDetail}from'../../../apps/web/src/features/handovers/HandoverDetail.tsx';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import{SidePanelPlacementProvider}from'../../../apps/web/src/ui/SidePanel.tsx';import'../../../apps/web/src/styles.css';createRoot(document.getElementById('root')).render(<RealtimeProvider><SidePanelPlacementProvider value={matchMedia('(max-width:1080px)').matches?'bottom':'side'}><HandoverDetail id="${item.id}" canWrite={new URLSearchParams(location.search).get('role')!=='worker'} onClose={()=>{}} onChanged={()=>{}}/></SidePanelPlacementProvider></RealtimeProvider>);`);
 await build({root:directory,configFile:false,logLevel:'silent',worker:{format:'es'},esbuild:{jsx:'automatic'},plugins:[{name:'handover-protocol-context',enforce:'pre',resolveId(source){if(/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source))return context;}}],define:{'import.meta.env.VITE_WAREHOUSE_API_BASE_URL':JSON.stringify(origin)},build:{outDir:dist}});
 browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
 const settle=async page=>page.evaluate(async()=>{await document.fonts.ready;await Promise.all(document.getAnimations().filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{})));});
 for(const [width,role] of [[390,'manager'],[1440,'manager'],[390,'worker']])await t.test(`${width}px ${role}: saved protocol and inline PDF canvas`,async()=>{
  const page=await browser.newPage({viewport:{width,height:900},locale:'ru-RU'});page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
  try{
   await page.goto(origin+'/?role='+role);const inspection=page.getByRole('dialog',{name:item.title,exact:true});await inspection.waitFor();
   if(width===390&&role==='manager'){await inspection.getByRole('button',{name:'Сформировать протокол',exact:true}).click();await inspection.getByRole('button',{name:/^Протокол осмотра помещения/}).waitFor();}
   assert.equal(await inspection.getByRole('button',{name:'Сформировать протокол',exact:true}).count(),0,'Current revision reuses the stored protocol instead of creating duplicates');
   await settle(page);await page.screenshot({path:path.join(directory,`protocol-saved-${role}-${width}.png`)});await inspection.getByRole('button',{name:/^Протокол осмотра помещения/}).click();
   const pdf=page.getByRole('dialog',{name:/^Протокол осмотра помещения/});await pdf.getByRole('img',{name:/^Страница 1 из /}).waitFor();await page.waitForFunction(()=>{const canvas=document.querySelector('.file-preview-page canvas');if(!canvas||canvas.width<100)return false;const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;let dark=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]&&pixels[i]<180&&pixels[i+1]<180&&pixels[i+2]<180)dark++;return dark>100;});await settle(page);await page.screenshot({path:path.join(directory,`protocol-pdf-${role}-${width}.png`)});
   assert.equal(await pdf.getByRole('alert').count(),0);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));assert.deepEqual(errors,[]);
  }finally{await page.close();}
 });
 const doc=f.db.data.entity_documents[0],call=async(url,role,method='GET',body)=>fetch(origin+url,{method,headers:{Authorization:'Bearer fixture-'+role,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 assert.equal((await call(`/api/documents/${doc.id}/file`,'tenant')).status,403,'A nonparticipant with the lease cannot read the file');
 const grant=await(await call(`/api/documents/${doc.id}/access`,'worker','POST',{})).json();assert.equal((await fetch(origin+grant.url)).status,200);
 const changed=await call(`/api/handovers/${item.id}`,'manager','PUT',{revision:item.revision,title:item.title,plannedAt:item.plannedAt,participantIds:[f.manager.id],reason:'Состав участников изменён'});assert.equal(changed.status,200);
 assert.equal((await fetch(origin+grant.url)).status,403);assert.equal((await call(`/api/documents/${doc.id}/file`,'worker')).status,403);assert.equal((await call(`/api/documents/${doc.id}`,'worker')).status,404);assert.equal((await(await call('/api/documents','worker')).json()).items.length,0);
 fs.writeFileSync(path.join(directory,'inspection-protocol.pdf'),files.values().next().value);
 assert.equal(f.db.data.entity_documents.length,1);assert.equal(files.size,1);assert.equal(f.db.getById('handover_inspections',item.id).status,'planned');console.log(`Retained local handover protocol captures: ${directory}`);
});
