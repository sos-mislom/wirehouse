import test from 'node:test';
import assert from 'node:assert/strict';
import {chatQueryTickets,chatMessagesForTickets,chatHistoryPath,chatThreadKey} from '../apps/web/src/shared/chat-query-plan.ts';
const tickets=[{id:'first',number:'SD-1',tenantId:'tenant'},{id:'second',number:'SD-2',tenantId:'tenant'}];
const comment={id:'message',authorName:'Worker',authorRole:'worker',sourceChannel:'web',audience:'internal',content:'Second conversation',createdAt:'2026-11-30T12:00:00Z'};
test('Internal tickets retain separate selectable conversations without a tenant master row',()=>{
 assert.equal(chatThreadKey({id:'one',tenantId:null}),'ticket:one');
 assert.equal(chatThreadKey({id:'two',tenantId:null}),'ticket:two');
 assert.equal(chatThreadKey({id:'one',tenantId:'tenant'}),'tenant');
});
test('Worker second conversation retains its own ID and number',()=>{
 const targets=chatQueryTickets(true,tickets,tickets[1]);
 const messages=chatMessagesForTickets(targets,[{...comment,ticketId:'second'}],false);
 assert.equal(targets.length,1);assert.equal(messages[0].ticketId,'second');assert.equal(messages[0].ticketNumber,'SD-2');
 assert.equal(messages.filter(x=>x.ticketId==='second').length,1);
});
test('Stale worker selection outside current permissions requests nothing',()=>{
 assert.deepEqual(chatQueryTickets(true,[tickets[0]],tickets[1]),[]);
 assert.deepEqual(chatQueryTickets(true,tickets,null),[]);
});
test('Manager and tenant batches preserve each response association',()=>{
 const targets=chatQueryTickets(false,tickets,tickets[1]);
 const messages=chatMessagesForTickets(targets,[{...comment,id:'one',ticketId:'first'}, {...comment,id:'two',ticketId:'second',authorRole:'tenant'}, {...comment,id:'stale',ticketId:'removed'}],true);
 assert.equal(chatHistoryPath(targets),'/api/chat/comments?tenantId=tenant');
 assert.deepEqual(messages.map(m=>[m.id,m.ticketId,m.direction]),[['one','first','incoming'],['two','second','outgoing']]);
});
