import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {fixture} from "../fixtures.mjs";
import {postgresFixture} from "./helpers.mjs";
import {openDatabase} from "../../apps/api/src/persistence/database.js";
import {saveSource, saveExternalLink, selectLinkAuthority, processExchange} from "../../apps/api/src/domain/accounting.js";

test("Two accounting sources retain one explicitly matched party through durable authority transfer and reconnect", {timeout:180000}, async(t) => {
  const f=fixture(), databases=[];
  let pg;
  t.after(async()=>{for(const db of databases)await db.close();if(pg)await pg.cleanup();f.cleanup();});
  const source=(name)=>saveSource(f.db,f.admin,null,{name,environment:"test",active:true});
  const bp=source("Бухгалтерия"), rental=source("Управление недвижимостью");
  const bind=(s,externalId,syncMode)=>saveExternalLink(f.db,{sourceId:s.id,entityType:"tenants",externalId,localId:f.tenant.id,version:0,syncMode});
  const bpLink=bind(bp,"bp-party","master"), rentalLink=bind(rental,"rent-party","reference");
  const item=(externalId,name)=>({externalId,name,version:1,inn:f.tenant.inn,contactName:"Анна",phone:"",email:"info@sever.example"});
  const packet=(body)=>({messageId:crypto.randomUUID(),environment:"test",schemaVersion:1,kind:"tenants",items:[body]});
  assert.equal(processExchange(f.db,bp.id,packet(item("bp-party","СеверТранс")),"test").status,"applied");
  assert.equal(processExchange(f.db,rental.id,packet(item("rent-party","Север Транс")),"test").status,"applied");
  pg=await postgresFixture(f.db.data);
  const a=await openDatabase({databaseUrl:pg.url});databases.push(a);
  const b=await openDatabase({databaseUrl:pg.url});databases.push(b);
  const choose=(db,id)=>db.requestScope({},()=>{const link=db.getById("external_links",id);return selectLinkAuthority(db,id,{updatedAt:link.updatedAt});});
  await choose(a,rentalLink.id);
  let state=await pg.readState();
  assert.equal(state.tenants.find(row=>row.id===f.tenant.id).name,"Север Транс");
  assert.equal(state.external_links.filter(row=>row.syncMode==="master").length,1);
  // Reverse transfer writes the earlier row first. The deferred DB invariant
  // must permit this atomic change without relying on collection/upsert order.
  await choose(b,bpLink.id);
  state=await pg.readState();
  assert.equal(state.tenants.find(row=>row.id===f.tenant.id).name,"СеверТранс");
  assert.equal(state.tenants.filter(row=>row.inn===f.tenant.inn).length,1);
  assert.equal(state.external_links.length,2);
  assert.equal(state.external_links.find(row=>row.id===rentalLink.id).sourceSnapshot.name,"Север Транс");
  const stale=state.external_links.find(row=>row.id===rentalLink.id).updatedAt;
  const competing=await Promise.allSettled([a,b].map(db=>db.requestScope({},()=>selectLinkAuthority(db,rentalLink.id,{updatedAt:stale}))));
  assert.equal(competing.filter(row=>row.status==="fulfilled").length,1);
  assert.equal(competing.filter(row=>row.status==="rejected"&&row.reason.code==="VERSION_CONFLICT").length,1);
  state=await pg.readState();
  assert.equal(state.external_links.filter(row=>row.syncMode==="master").length,1);
  assert.equal(state.tenants.find(row=>row.id===f.tenant.id).name,"Север Транс");
  const client=await pg.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE warehouse.external_links SET sync_mode='master' WHERE id=$1",[bpLink.id]);
    await assert.rejects(client.query("SET CONSTRAINTS warehouse.external_link_single_master IMMEDIATE"),{code:"23505"});
    await client.query("ROLLBACK");
  } finally {client.release();}
  assert.equal((await pg.readState()).external_links.filter(row=>row.syncMode==="master").length,1);
});
