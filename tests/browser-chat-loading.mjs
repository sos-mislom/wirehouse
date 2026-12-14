import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';
import {once} from 'node:events';import {build} from 'vite';import {chromium} from 'playwright';

test('Live workspace loads the selected worker conversation and avoids forbidden finance reads',{timeout:60000},async t=>{
 const base=path.resolve('.local/chat-loading-tests');fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'run-'));
 fs.writeFileSync(path.join(dir,'index.html'),'<div id="root"></div><script type="module" src="./entry.jsx"></script>');
 fs.writeFileSync(path.join(dir,'entry.jsx'),`
import React,{useState}from'react';import{createRoot}from'react-dom/client';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import{useLiveWorkspace}from'../../../apps/web/src/state/useLiveWorkspace.ts';
const grouped=location.search.includes('grouped');
const tickets=[{id:'first',number:'SD-1',tenantId:'tenant'},{id:'second',number:'SD-2',tenantId:'tenant'},...(grouped?Array.from({length:98},(_,i)=>({id:'extra-'+i,number:'EX-'+i,tenantId:'tenant'})):[])],noop=()=>{},engineer=grouped||location.search.includes('engineer');
const otherTickets=[{id:'third',number:'SD-3',tenantId:'other'},{id:'fourth',number:'SD-4',tenantId:'other'}];
const user={id:'actor',role:engineer?'manager':'worker',permissions:['workspace.read','readings.review']};
function App(){const[otherGroup,setOtherGroup]=useState(false);const[selected,setSelected]=useState('second'),[messages,setMessages]=useState([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
const m={session:{token:'fixture',user},isManagerShell:engineer,managerScreen:grouped?'chat':'billing',isWorker:!engineer,isTenant:false,activeWorkspaceSection:'service',workerChatVisible:true,overview:{tenants:[]},selectedTicketId:'',tickets:otherGroup?otherTickets:tickets,selectedTenantId:'',selectedChatTenantId:grouped?(otherGroup?'other':'tenant'):'',selectedChatTickets:otherGroup?otherTickets:tickets,selectedChatTargetTicket:tickets.find(x=>x.id===selected),setSession:noop,setOverview:noop,setTickets:noop,setOperations:noop,setTicketComments:noop,setTicketAttachments:noop,setTicketHistory:noop,setTenantDetail:noop,setTenantDetailBusy:noop,setChecklistTemplates:noop,setBillingInvoices:noop,setSelectedBillingInvoiceId:noop,setBillingReconciliation:noop,setImportBatches:noop,setImportApprovals:noop,setSystemReadiness:noop,setChatMessages:setMessages,setChatBusy:setBusy,setError};
useLiveWorkspace(m);return <><button onClick={()=>setOtherGroup(true)}>Other group</button><button onClick={()=>setSelected('first')}>First</button><button onClick={()=>setSelected('second')}>Second</button><div role="log">{messages.filter(x=>grouped||x.ticketId===selected).map(x=><p key={x.id}>{x.ticketNumber}: {x.content}</p>)}</div><div role="status">{busy?'loading':'ready'}</div><div role="alert">{error}</div></>}
createRoot(document.getElementById('root')).render(<RealtimeProvider><App/></RealtimeProvider>);
`);
 await build({root:dir,configFile:false,logLevel:'silent',build:{outDir:path.join(dir,'dist')}});
 const server=http.createServer((req,res)=>{const file=path.join(dir,'dist',req.url.split('?')[0]==='/'?'index.html':req.url.split('?')[0]);if(!fs.existsSync(file)){res.writeHead(404).end();return;}res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':'text/html');res.end(fs.readFileSync(file));});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined});t.after(()=>browser.close());const page=await browser.newPage();const requests=[],errors=[];let failSecond=false;const user={id:'actor',role:'worker',permissions:['workspace.read']};page.on('pageerror',e=>errors.push(e.message));
 let allowOther;const gate=new Promise(resolve=>{allowOther=resolve;});
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url());requests.push(url.pathname);
  const thread=url.pathname.match(/^\/api\/tickets\/(first|second)\/comments$/);
  if(thread?.[1]==='second'&&failSecond){await route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'Conversation unavailable',code:'VALIDATION_ERROR'})});return;}
  if(url.pathname==='/api/chat/comments'){
    if(url.searchParams.get('tenantId')==='other'){
      await gate;await route.fulfill({json:{items:[{id:'other-message',ticketId:'third',content:'Other group message',createdAt:'2026-12-01T12:00:00Z'}]}});return;
    }
    assert.equal(url.searchParams.get('tenantId'),'tenant');
    await route.fulfill({json:{items:[{id:'grouped-message',ticketId:'second',content:'Grouped second',createdAt:'2026-12-01T10:00:00Z'}]}});return;
  }
  const body=thread?{items:[{ticketId:thread[1],id:'message-'+thread[1],authorName:'Colleague',authorRole:'manager',sourceChannel:'web',audience:'internal',content:'Conversation '+thread[1],createdAt:'2026-11-30T12:00:00Z'}]}:url.pathname==='/api/auth/me'?{user}:{items:[],epoch:'00000000-0000-4000-8000-000000000001',revision:0};
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
 });
 const origin='http://127.0.0.1:'+server.address().port;
 await page.goto(origin);await page.getByText('SD-2: Conversation second',{exact:true}).waitFor();
 assert.ok(!requests.includes('/api/tickets/first/comments'));
 await page.getByRole('button',{name:'First',exact:true}).click();await page.getByText('SD-1: Conversation first',{exact:true}).waitFor();assert.equal(await page.getByText('SD-2: Conversation second',{exact:true}).count(),0);
 await page.getByRole('button',{name:'Second',exact:true}).click();await page.getByText('SD-2: Conversation second',{exact:true}).waitFor();
 failSecond=true;await page.goto(origin+'/?failed');await page.getByRole('alert').filter({hasText:'Conversation unavailable'}).waitFor();
 await page.getByRole('button',{name:'First',exact:true}).click();await page.getByText('SD-1: Conversation first',{exact:true}).waitFor();assert.equal(await page.getByRole('alert').textContent(),'');failSecond=false;
 requests.length=0;await page.goto(origin+'/?engineer');await page.getByRole('status').filter({hasText:'ready'}).waitFor();await page.waitForTimeout(400);
 assert.ok(!requests.some(p=>p.startsWith('/api/billing/')||p==='/api/import-batches'||p==='/api/import-approvals'));requests.length=0;await page.goto(origin+'/?grouped');await page.getByText('SD-2: Grouped second',{exact:true}).waitFor();
 assert.equal(requests.filter(path=>path==='/api/chat/comments').length,1);
 assert.equal(requests.filter(path=>/^\/api\/tickets\/[^/]+\/comments$/.test(path)).length,0);
 await page.getByRole('button',{name:'Other group'}).click();
 await page.getByRole('status').filter({hasText:'loading'}).waitFor();
 assert.equal(await page.getByRole('log').textContent(),'');
 allowOther();await page.getByText('SD-3: Other group message',{exact:true}).waitFor();
 assert.equal(await page.getByText('SD-2: Grouped second',{exact:true}).count(),0);assert.deepEqual(errors,[]);
});
