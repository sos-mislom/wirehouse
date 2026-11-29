import {backgroundJobNames} from '../persistence/background-jobs.js';

export function createBackgroundJobsService(repository,{heartbeatMs=30000,leaseSeconds=120}={}){
  const inFlight=new Map();
  const run=(name,fn)=>{
    if(!backgroundJobNames.includes(name))return Promise.reject(new Error('Unregistered background job'));
    if(inFlight.has(name))return inFlight.get(name);
    const promise=(async()=>{
      const claim=await repository.claimBackgroundJob(name,{leaseSeconds});
      if(!claim)return {skipped:true};
      const heartbeat=setInterval(()=>{void repository.heartbeatBackgroundJob(claim).catch(()=>{});},heartbeatMs);heartbeat.unref?.();
      try{const result=await fn();await repository.finishBackgroundJob(claim);return result;}
      catch(error){await repository.finishBackgroundJob(claim,error).catch(()=>{});throw error;}
      finally{clearInterval(heartbeat);}
    })().finally(()=>inFlight.delete(name));
    inFlight.set(name,promise);return promise;
  };
  return {run};
}
