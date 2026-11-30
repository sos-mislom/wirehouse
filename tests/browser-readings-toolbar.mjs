import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {build} from 'vite';
import {chromium} from 'playwright';

test('Reading toolbar remains compact and usable at phone and desktop widths', {timeout:90000}, async t=>{
 const base=path.resolve('.local/readings-toolbar-tests');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'run-')),dist=path.join(dir,'dist');
 let browser,server;
 t.after(async()=>{await browser?.close();if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}});
 const data={meters:[{id:'meter',name:'Счётчик холодной воды А-101',propertyId:'property',unitId:'unit',resource:'water',scope:'individual',active:true,initialValue:70}],periods:[{id:'period',name:'Ноябрь 2026',propertyId:'property',startsOn:'2026-11-01',endsOn:'2026-12-31',photoRequired:true,thresholdPercent:50}],submissions:[{id:'submission',meterId:'meter',periodId:'period',propertyId:'property',value:70.812,previous:70,consumption:0.812,status:'pending',anomaly:false,reason:'',photoDocumentId:null,submittedBy:'tenant',createdAt:'2026-11-30T05:00:00Z',updatedAt:'2026-11-30T05:00:00Z'}],readings:[],accounts:[]};
 server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://127.0.0.1').pathname;
  if(pathname==='/api/readings'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));return;}
  const file=path.resolve(dist,'.'+pathname),chosen=file===dist?path.join(dist,'index.html'):file;
  if(!chosen.startsWith(dist+path.sep)||!fs.existsSync(chosen)||!fs.statSync(chosen).isFile()){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',chosen.endsWith('.js')?'text/javascript':chosen.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(chosen));
 });server.listen(0,'127.0.0.1');await once(server,'listening');const origin=`http://127.0.0.1:${server.address().port}`;
 fs.writeFileSync(path.join(dir,'index.html'),'<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
 const context=path.join(dir,'context.jsx').replaceAll('\\','/');
 fs.writeFileSync(context,`export function useWorkspace(){const query=new URLSearchParams(location.search),role=query.get('role')||'tenant';return {session:{token:'isolated-layout-token',user:{id:role,role,permissions:query.get('submit')==='0'?['workspace.read']:['workspace.read','readings.submit']}},overview:{properties:[{id:'property',name:'Логопарк Север'}],units:[{id:'unit',number:'А-101'}]},refreshWorkspace:async()=>{},readingNotification:null,setReadingNotification:()=>{}}}`);
 fs.writeFileSync(path.join(dir,'entry.jsx'),`import React from'react';import{createRoot}from'react-dom/client';import{ReadingsWorkspace}from'../../../apps/web/src/features/business/ReadingsWorkspace.tsx';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import{SidePanelPlacementProvider}from'../../../apps/web/src/ui/SidePanel.tsx';import'../../../apps/web/src/styles.css';createRoot(document.getElementById('root')).render(<RealtimeProvider><SidePanelPlacementProvider value={matchMedia('(max-width:1080px)').matches?'bottom':'side'}><main style={{padding:16,maxWidth:1200,margin:'auto',minWidth:0}}><ReadingsWorkspace/></main></SidePanelPlacementProvider></RealtimeProvider>);`);
 await build({root:dir,configFile:false,logLevel:'silent',worker:{format:'es'},esbuild:{jsx:'automatic'},plugins:[{name:'own-reading-layout-context',enforce:'pre',resolveId(source){if(/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source))return context;}}],define:{'import.meta.env.VITE_WAREHOUSE_API_BASE_URL':JSON.stringify(origin)},build:{outDir:dist}});
 browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||(process.platform==='win32'?'msedge':undefined)});
 for(const role of ['tenant','worker','manager'])for(const width of [320,360,390,768,1440]){
  const page=await browser.newPage({viewport:{width,height:844},locale:'ru-RU'});page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
   await page.goto(`${origin}/?role=${role}`);await page.getByRole('row').filter({hasText:'Счётчик холодной воды А-101'}).first().waitFor();await page.evaluate(()=>document.fonts.ready);
   const submit=page.getByRole('button',{name:'Прикрепить показания',exact:true}),search=page.getByRole('searchbox',{name:'Поиск: Показания'}),status=page.getByRole('button',{name:'Статус показания: Все статусы'}),settings=page.getByRole('button',{name:'Вид таблицы: Показания'});
   const facts=await page.evaluate(()=>{const area=document.querySelector('.readings-workspace');return {viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,toolbar:area.querySelector('.filter-bar-main').getBoundingClientRect().toJSON(),button:area.querySelector('.readings-submit-trigger').getBoundingClientRect().toJSON(),search:area.querySelector('.filter-search').getBoundingClientRect().toJSON(),buttonOverflow:area.querySelector('.readings-submit-trigger').scrollWidth>area.querySelector('.readings-submit-trigger').clientWidth};});
   fs.writeFileSync(path.join(dir,`${role}-${width}.json`),JSON.stringify(facts,null,2));
   await page.screenshot({path:path.join(dir,`${role}-${width}.png`),fullPage:true});
   assert.ok(facts.scroll<=facts.viewport+1,`${role} ${width}: horizontal overflow`);assert.equal(facts.buttonOverflow,false,`${role} ${width}: CTA text clipped`);
   if(width===360||width===390){const filter=await status.boundingBox(),view=await settings.boundingBox();assert.ok(Math.abs(facts.button.y-facts.search.y)<=1,`${role} ${width}: search and CTA differ`);assert.ok(Math.abs(filter.y-facts.button.y)<=1&&Math.abs(view.y-facts.button.y)<=1,`${role} ${width}: tools wrap`);}
   if(width===360){await search.fill('холодной');const expanded=await search.boundingBox();assert.ok(expanded.width>width-50,'Focused phone search expands');await search.evaluate(input=>input.blur());await submit.click();await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});}
   assert.deepEqual(errors,[]);fs.writeFileSync(path.join(dir,`${role}-${width}.json`),JSON.stringify(facts,null,2));
  }finally{await page.close();}
 }
 for(const role of ['tenant','worker','manager']){
  const page=await browser.newPage({viewport:{width:390,height:844},locale:'ru-RU'});
  try{
   await page.goto(`${origin}/?role=${role}&submit=0`);await page.getByRole('row').filter({hasText:'Счётчик холодной воды А-101'}).first().waitFor();
   assert.equal(await page.getByRole('button',{name:'Прикрепить показания',exact:true}).count(),0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),`${role} read-only layout overflows`);
  }finally{await page.close();}
 }
 console.log(`Retained toolbar captures: ${dir}`);
});
