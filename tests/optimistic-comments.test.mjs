import test from 'node:test';
import assert from 'node:assert/strict';
import {mergePendingComments,mergePendingChat} from '../apps/web/src/shared/optimistic-comments.ts';
const comment={id:'server-one',ticketId:'ticket',authorId:'worker',authorName:'Alex',authorRole:'worker',sourceChannel:'web',audience:'client',content:'Hello',createdAt:'2026-11-30T12:00:00Z'};
test('acknowledged local messages deduplicate by server identity and stay in their ticket',()=>{
 const p={clientId:'client',owner:'session',ticketNumber:'SD-1',status:'sent',comment};
 assert.equal(mergePendingComments([comment],[p],'ticket').length,1);
 assert.equal(mergePendingComments([],[p],'other').length,0);
 assert.equal(mergePendingChat([],[p],['ticket'])[0].direction,'outgoing');
});
test('offline acknowledgements match one-to-one and never consume old identical text',()=>{
 const pending=[0,1].map(i=>({clientId:'client'+i,owner:'session',ticketNumber:'SD-1',status:'queued',comment:{...comment,id:'pending-'+i}}));
 const one=mergePendingComments([comment],pending,'ticket');assert.equal(one.length,2);assert.equal(one.filter(x=>x.clientStatus==='queued').length,1);
 const old={...comment,createdAt:'2026-11-29T12:00:00Z'};assert.equal(mergePendingComments([old],pending,'ticket').length,3);
});
