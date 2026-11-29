import test from "node:test";
import assert from "node:assert/strict";
import {fixture} from "./fixtures.mjs";
import {saveOperation} from "../apps/api/src/operations.js";
import {saveReadingPeriod,submitReading,reviewReading} from "../apps/api/src/domain/readings.js";
import {meterSpecification,validateMeterValue} from "../apps/api/src/domain/meter-specifications.js";
import {operationFormDto} from "../apps/web/src/api/operation-form.ts";
const body=(f,patch={})=>({propertyId:f.property.id,unitId:f.unit.id,name:"Счётчик в помещении",scope:"individual",resource:"water",serialNumber:"18049327",tariff:50,initialValue:100,coefficient:2,digits:6,decimalPlaces:3,maxConsumption:15,responsibleId:f.worker.id,active:true,...patch});
function period(f){const today=new Date().toISOString().slice(0,10);return saveReadingPeriod(f.db,f.manager,{propertyId:f.property.id,name:"Ноябрь",startsOn:today.slice(0,7)+"-01",endsOn:today,photoRequired:false,thresholdPercent:50});}
test("Meter rules validate physical digits, decimal precision and nullable form thresholds",()=>{
 assert.deepEqual(meterSpecification({}),{coefficient:1,digits:12,decimalPlaces:10,commissionedOn:null,maxConsumption:null});
 assert.throws(()=>validateMeterValue({digits:4,decimalPlaces:2},10000),e=>e.code==="METER_DIGITS_EXCEEDED");
 assert.throws(()=>validateMeterValue({digits:4,decimalPlaces:2},99.001),e=>e.code==="METER_PRECISION_EXCEEDED");
 assert.doesNotThrow(()=>validateMeterValue({digits:4,decimalPlaces:2},99.12));
 const dto=operationFormDto("meters",{coefficient:1,digits:8,decimalPlaces:3,maxConsumption:null,commissionedOn:""});
 assert.equal(dto.maxConsumption,null);assert.equal(dto.commissionedOn,null);
});
test("A commissioning date blocks premature readings; high physical consumption requires an engineer reason",()=>{
 const f=fixture();try{
  const p=period(f),future=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const meter=saveOperation(f.db,f.manager,"meters",null,body(f,{commissionedOn:future}));
  const reading={meterId:meter.id,periodId:p.id,accountId:null,photoDocumentId:null,value:110};
  assert.throws(()=>submitReading(f.db,f.manager,reading),e=>e.code==="METER_NOT_COMMISSIONED");
  saveOperation(f.db,f.manager,"meters",meter.id,body(f,{commissionedOn:p.startsOn}));
  const submitted=submitReading(f.db,f.manager,reading);assert.equal(submitted.anomaly,true);
  // JSONB canonicalizes key order between submission and review.
  submitted.meterSpecification=Object.fromEntries(Object.entries(submitted.meterSpecification).reverse());
  assert.throws(()=>reviewReading(f.db,f.manager,submitted.id,{updatedAt:submitted.updatedAt,accepted:true,reason:""}));
  reviewReading(f.db,f.manager,submitted.id,{updatedAt:submitted.updatedAt,accepted:true,reason:"Подтверждён повышенный расход при промывке"});
  const accepted=f.db.data.resource_readings.find(r=>r.meterId===meter.id);
  assert.equal(accepted.rawConsumption,10);assert.equal(accepted.coefficient,2);assert.equal(accepted.consumption,20);assert.equal(accepted.amount,1000);
 }finally{f.cleanup();}
});
test("An engineer cannot accept against a changed meter specification and prior amounts remain unchanged",()=>{
 const f=fixture();try{
  const p=period(f),meter=saveOperation(f.db,f.manager,"meters",null,body(f,{maxConsumption:null}));
  const row=submitReading(f.db,f.manager,{meterId:meter.id,periodId:p.id,accountId:null,photoDocumentId:null,value:105});
  saveOperation(f.db,f.manager,"meters",meter.id,body(f,{maxConsumption:null,coefficient:3}));
  assert.throws(()=>reviewReading(f.db,f.manager,row.id,{updatedAt:row.updatedAt,accepted:true,reason:"Проверено"}),e=>e.code==="METER_SPECIFICATION_CHANGED");
  assert.equal(f.db.data.resource_readings.length,0);assert.equal(f.db.getById("reading_submissions",row.id).status,"pending");
 }finally{f.cleanup();}
});
