import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {build} from 'vite';
import {chromium} from 'playwright';

test('Chat sends immediately, keeps pending failures retryable, and rolls checklist back', {timeout:60000}, async t=>{
  const base=path.resolve('.local/optimistic-chat-tests');fs.mkdirSync(base,{recursive:true});
  const dir=fs.mkdtempSync(path.join(base,'run-'));
  fs.writeFileSync(path.join(dir,'index.html'),'<div id="root"></div><script type="module" src="./entry.jsx"></script>');
  fs.writeFileSync(path.join(dir,'entry.jsx'),`
import React,{useState}from'react';import{createRoot}from'react-dom/client';
import{useTicketsActions}from'../../../apps/web/src/state/actions/tickets.ts';
import{submitCommentOnEnter}from'../../../apps/web/src/shared/comment-send-key.ts';
import{TicketOperationsBlock}from'../../../apps/web/src/features/tickets/TicketOperationsBlock.tsx';
import{PendingCommentStatus}from'../../../apps/web/src/ui/PendingCommentStatus.tsx';
const initial={id:'ticket-one',number:'SD-1',updatedAt:'2026-11-30T10:00:00Z',checklistItems:[{id:'item-one',label:'Check',completed:false}]};
function App(){const[draft,setDraft]=useState({content:'',audience:'client'}),[tickets,setTickets]=useState([initial]),[error,setError]=useState('');
const [workflow,setWorkflow]=useState({item:null,capabilities:{execute:false}});
window.setChecklistWorkflow=(execute,state)=>setWorkflow({capabilities:{execute},item:state?{state}:null});
const a=useTicketsActions({session:{token:'fixture',user:{id:'worker',fullName:'Alex',role:'worker'}},ticketForm:{unitId:'unit'},selectedTicket:tickets[0],selectedChatTargetTicket:tickets[0],chatDraft:draft,setChatDraft:setDraft,commentForm:draft,setCommentForm:setDraft,setTicketComments:()=>{},setTickets,tickets,canUpdateTickets:true,locale:'ru',setError,setBusyAction:()=>{},setNotice:()=>{},refreshWorkspace:async()=>{},managerUi:{noThreadTarget:'Missing'},setTicketAttachments:()=>{},setTicketForm:()=>{}});
window.checklistContext={locale:'ru',canUpdateTickets:true,isManagerShell:true,...a};
return <><form onSubmit={a.handleChatSubmit}><textarea aria-label="Message" value={draft.content} onChange={e=>setDraft({...draft,content:e.target.value})} onKeyDown={submitCommentOnEnter}/><button>Send</button></form><div role="log">{a.pendingComments.map(p=><article key={p.clientId} data-state={p.status}><p>{p.comment.content}</p><PendingCommentStatus comment={{clientId:p.clientId,clientStatus:p.status}} onRetry={a.retryPendingComment} locale="ru"/></article>)}</div><TicketOperationsBlock ticket={tickets[0]} workflow={workflow} includeContext={false}/><span role="alert">{error}</span></>};createRoot(document.getElementById('root')).render(<App/>);
`);
  await build({root:dir,configFile:false,logLevel:'silent',esbuild:{jsx:'automatic'},plugins:[{
    name:'checklist-workspace-fixture',enforce:'pre',
    resolveId(id){if(id.endsWith('/app/WorkspaceContext'))return 'virtual:checklist-workspace';},
    load(id){if(id==='virtual:checklist-workspace')return 'export const useWorkspace=()=>window.checklistContext';}
  }],build:{outDir:path.join(dir,'dist')}});
  const server=http.createServer((req,res)=>{
    const file=path.join(dir,'dist',req.url==='/'?'index.html':req.url.split('?')[0]);
    if(!fs.existsSync(file)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':'text/html');res.end(fs.readFileSync(file));
  });server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':undefined});t.after(()=>browser.close());const page=await browser.newPage();
  const requests=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',route=>{requests.push(route);});
  await page.goto('http://127.0.0.1:'+server.address().port);
  const input=page.getByRole('textbox',{name:'Message'});
  await input.fill('Hello');await input.press('Shift+Enter');assert.equal(await input.inputValue(),'Hello\n');assert.equal(requests.length,0);
  await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true});assert.equal(requests.length,0);
  await input.fill('First message');await input.press('Enter');
  await page.locator('[data-state="sending"]').waitFor();assert.equal(await input.inputValue(),'');
  await page.waitForFunction(()=>document.querySelector('[data-state="sending"]')?.textContent.includes('First message'));
  while(requests.length<1)await page.waitForTimeout(10);
  const first=requests.shift(),key=first.request().headers()['idempotency-key'];assert.ok(key);
  await first.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'Rejected',code:'VALIDATION_ERROR'})});
  await page.locator('[data-state="failed"]').waitFor();
  await input.fill('Next draft');await page.getByRole('button',{name:'Повторить'}).click();
  while(requests.length<1)await page.waitForTimeout(10);
  const retry=requests.shift();assert.equal(retry.request().headers()['idempotency-key'],key);
  await retry.fulfill({status:200,contentType:'application/json',body:JSON.stringify({item:{id:'server-comment',ticketId:'ticket-one',authorId:'worker',authorName:'Alex',authorRole:'worker',sourceChannel:'web',audience:'client',content:'First message',createdAt:'2026-11-30T11:00:00Z'}})});
  await page.locator('[data-state="sent"]').waitFor();assert.equal(await input.inputValue(),'Next draft');
  const checkbox=page.getByRole('checkbox',{name:'Check'});
  const readOnly=page.getByRole('listitem').filter({hasText:'Check'});
  for(const [execute,state] of [[false,null],[false,'registered'],[true,'awaiting_acceptance'],[true,'accepted'],[true,'closed']]){
    await page.evaluate(([execute,state])=>window.setChecklistWorkflow(execute,state),[execute,state]);
    await readOnly.getByRole('img',{name:'Ожидает выполнения'}).waitFor();
    assert.equal(await checkbox.count(),0);
    await readOnly.click();
    assert.equal(requests.length,0);
  }
  await page.evaluate(()=>window.setChecklistWorkflow(true,'in_progress'));
  await checkbox.check();assert.equal(await checkbox.isChecked(),true);
  while(requests.length<1)await page.waitForTimeout(10);
  await requests.shift().fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'Cannot save',code:'VALIDATION_ERROR'})});
  await page.waitForFunction(()=>document.querySelector('input[type=checkbox]').checked===false);
  assert.deepEqual(errors,[]);
});
