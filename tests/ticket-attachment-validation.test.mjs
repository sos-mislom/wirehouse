import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { fixture } from './fixtures.mjs';
import { createTicketsRoutes } from '../apps/api/src/routes/tickets.js';
import { decodeAttachmentContent } from '../apps/api/src/services/attachment-upload.js';

test('Attachment decoding rejects ignored garbage, truncated encoding and noncanonical padding bits',()=>{
  for (const value of ['', null, 'aGVsbG8=!!', 'aGVsbG8=\n', 'Zg', 'Zh==', 'Zm9=', '===='])
    assert.throws(()=>decodeAttachmentContent(value),e=>e.status===400);
  assert.deepEqual(decodeAttachmentContent('AAH//g=='),Buffer.from([0,1,255,254]));
  assert.equal(decodeAttachmentContent(Buffer.from('1234').toString('base64'),4).length,4);
  assert.throws(()=>decodeAttachmentContent(Buffer.from('12345').toString('base64'),4),e=>e.status===413&&e.code==='FILE_TOO_LARGE');
});

test('Actual ticket upload rejects malformed Base64 before storage and preserves valid attachment bytes',async t=>{
  const f=fixture();t.after(f.cleanup);
  const ticket=f.db.createTicket({unitId:f.unit.id,tenantId:f.tenant.id,leaseId:f.lease.id,assignedTo:f.worker.id,createdBy:f.manager.id,category:'electrical',priority:'medium',title:'Attachment',description:'Upload validation'});
  const calls=[];
  const response=(status)=>(res,body)=>Object.assign(res,{status,body});
  const route=createTicketsRoutes({db:f.db,requireAuth:()=>f.manager,getTicketForUser:(_,id)=>f.db.getTicket(id),forbidden:response(403),notFound:response(404),badRequest:response(400),created:response(201),conflict:(res,error)=>response(error.status??409)(res,{error:error.message}),validateRequired:(body,keys)=>keys.find(k=>!body[k]),sanitizeFilename:x=>x,ticketAttachmentPathFor:name=>'attachments/'+name,ensureTicketAttachmentWithinStorage:()=>true,inferMediaType:()=> 'document',normalizeTicketAttachment:x=>x,fileStorage:{put:async input=>calls.push({kind:'put',content:input.content}),delete:async()=>calls.push({kind:'delete'})}});
  const send=async contentBase64=>{
    const req=Readable.from([Buffer.from(JSON.stringify({fileName:'result.txt',mimeType:'text/plain',contentBase64}))]);
    req.url=`/api/tickets/${ticket.id}/attachments`;req.method='POST';req.headers={'content-type':'application/json'};
    const res={};await route(req,res,new URL(req.url,'http://localhost'));return res;
  };
  const before=JSON.stringify(f.db.data);
  await assert.rejects(send('aGVsbG8=!!'),e=>e.status===400);
  assert.deepEqual(calls,[]);assert.equal(JSON.stringify(f.db.data),before);
  await assert.rejects(send('aGVsbG8'),e=>e.status===400);
  assert.deepEqual(calls,[]);assert.equal(JSON.stringify(f.db.data),before);
  const result=await send('aGVsbG8=');
  assert.equal(result.status,201);assert.deepEqual(calls.map(x=>x.kind),['put']);
  assert.deepEqual(calls[0].content,Buffer.from('hello'));assert.equal(f.db.listTicketAttachments(ticket.id).length,1);
});
