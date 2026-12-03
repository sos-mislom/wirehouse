import test from 'node:test';
import assert from 'node:assert/strict';
import {readingDeliveryStatus,matchesReadingDelivery} from '../apps/web/src/features/business/reading-delivery.ts';

const reading=(overrides={})=>({id:'s',status:'accepted',sourceId:'accounting',accountingTransferredAt:null,...overrides});

test('Reading UI never treats review acceptance or an unconfirmed delivery as native posting',()=>{
 assert.equal(readingDeliveryStatus(reading()),'pending','Older APIs without delivery status remain compatible');
 assert.equal(readingDeliveryStatus(reading({accountingStatus:'failed'})),'failed');
 assert.equal(readingDeliveryStatus(reading({accountingStatus:'failed',accountingTransferredAt:'2026-12-03T08:30:00Z'})),'failed','Current delivery status takes precedence over a stale timestamp');
 assert.equal(readingDeliveryStatus(reading({accountingStatus:'unconfirmed'})),'unconfirmed');
 assert.equal(readingDeliveryStatus(reading({accountingStatus:'transferred'})),'unconfirmed','Status without confirmation time cannot claim transfer');
 assert.equal(readingDeliveryStatus(reading({accountingStatus:'transferred',accountingTransferredAt:'not-a-date'})),'unconfirmed');
 assert.equal(readingDeliveryStatus(reading({accountingTransferredAt:'2026-12-03T08:30:00Z'})),'transferred','Old confirmed DTOs retain their proof');
 assert.equal(readingDeliveryStatus(reading({status:'rejected',accountingTransferredAt:'2026-12-03T08:30:00Z'})),'not_accepted');
 assert.equal(readingDeliveryStatus(reading({sourceId:null})),'not_required');
});

test('Not transferred report selection contains only accepted source-bound readings awaiting a native ACK',()=>{
 const examples=[reading({id:'queued',accountingStatus:'pending'}),reading({id:'failed',accountingStatus:'failed'}),reading({id:'legacy',accountingStatus:'unconfirmed'}),reading({id:'posted',accountingStatus:'transferred',accountingTransferredAt:'2026-12-03T08:30:00Z'}),reading({id:'review',status:'pending'}),reading({id:'rejected',status:'rejected'}),reading({id:'local',sourceId:null})];
 assert.deepEqual(examples.filter(row=>matchesReadingDelivery(row,'not_transferred')).map(row=>row.id),['queued','failed','legacy']);
 assert.deepEqual(examples.filter(row=>matchesReadingDelivery(row,'failed')).map(row=>row.id),['failed']);
 assert.deepEqual(examples.filter(row=>matchesReadingDelivery(row,'transferred')).map(row=>row.id),['posted']);
 assert.equal(examples.filter(row=>matchesReadingDelivery(row,'')).length,7);
 assert.equal(examples.filter(row=>matchesReadingDelivery(row,'invalid')).length,0);
});
