import test from 'node:test';
import assert from 'node:assert/strict';
import {createBackgroundJobsService} from '../apps/api/src/services/background-jobs.js';

test('A job shares its current invocation, records success only after completion, and leaves another process lease alone',async()=>{
  const calls=[],repository={claimBackgroundJob:async(name)=>{calls.push('claim');return{name,runId:'one'};},heartbeatBackgroundJob:async()=>{},finishBackgroundJob:async(claim,error)=>calls.push(error?'failed':'succeeded')};
  const service=createBackgroundJobsService(repository);let release;const waiting=new Promise((r)=>release=r),fn=async()=>{calls.push('run');await waiting;return 7;};
  const first=service.run('maintenance',fn),second=service.run('maintenance',fn);assert.equal(first,second);await new Promise(r=>setImmediate(r));assert.deepEqual(calls,['claim','run']);release();assert.equal(await first,7);assert.deepEqual(calls,['claim','run','succeeded']);
  repository.claimBackgroundJob=async()=>null;assert.deepEqual(await service.run('maintenance',()=>assert.fail('A live foreign lease must not execute')),{skipped:true});
});
test('Failure is recorded without swallowing the business error; unregistered job cannot execute',async()=>{
  const failed=[],error=Object.assign(new Error('Private data must not be serialized'),{code:'FAILED_ACTION'}),service=createBackgroundJobsService({claimBackgroundJob:async(name)=>({name,runId:'two'}),heartbeatBackgroundJob:async()=>{},finishBackgroundJob:async(_claim,failure)=>failed.push(failure)});
  await assert.rejects(service.run('notification_delivery',async()=>{throw error;}),(e)=>e===error);assert.deepEqual(failed,[error]);await assert.rejects(service.run('arbitrary',()=>assert.fail()),/Unregistered/);
});
