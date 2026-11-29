import crypto from 'node:crypto';

export const backgroundJobNames=['maintenance','notification_delivery','observability'];
const assertName=(name)=>{if(!backgroundJobNames.includes(name))throw new Error('Unregistered background job');};
const failureCode=(error)=>typeof error?.code==='string'&&/^[A-Z0-9_]{2,80}$/.test(error.code)?error.code:'JOB_EXECUTION_FAILED';
export function createBackgroundJobsRepository(pool,{readClient=()=>pool}={}){
  const transaction=async(fn)=>{const client=await pool.connect();try{await client.query('BEGIN');const value=await fn(client);await client.query('COMMIT');return value;}catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}};
  return {
    async claimBackgroundJob(name,{leaseSeconds=120}={}){
      assertName(name);if(!Number.isInteger(leaseSeconds)||leaseSeconds<1||leaseSeconds>3600)throw new Error('Invalid job lease');
      return transaction(async(client)=>{
        await client.query(`INSERT INTO warehouse.background_jobs(name,status,consecutive_failures,skipped_count) VALUES($1,'never',0,0) ON CONFLICT DO NOTHING`,[name]);
        const {rows:[job]}=await client.query(`SELECT *,lease_until>clock_timestamp() AS lease_live FROM warehouse.background_jobs WHERE name=$1 FOR UPDATE`,[name]);
        if(job.status==='running'&&job.lease_live){await client.query('UPDATE warehouse.background_jobs SET skipped_count=skipped_count+1,last_skipped_at=clock_timestamp() WHERE name=$1',[name]);return null;}
        if(job.status==='running'){
          await client.query(`UPDATE warehouse.background_job_runs SET status='lease_expired',finished_at=clock_timestamp(),error_code='JOB_LEASE_EXPIRED' WHERE id=$1 AND status='running'`,[job.run_id]);
          await client.query(`UPDATE warehouse.background_jobs SET last_failure_at=clock_timestamp(),last_failure_code='JOB_LEASE_EXPIRED',consecutive_failures=consecutive_failures+1 WHERE name=$1`,[name]);
        }
        const runId=crypto.randomUUID();
        await client.query(`UPDATE warehouse.background_jobs SET status='running',run_id=$2,last_started_at=clock_timestamp(),heartbeat_at=clock_timestamp(),lease_until=clock_timestamp()+make_interval(secs=>$3) WHERE name=$1`,[name,runId,leaseSeconds]);
        await client.query(`INSERT INTO warehouse.background_job_runs(id,job_name,status,started_at) VALUES($1,$2,'running',clock_timestamp())`,[runId,name]);
        // Retain the newest200 attempts for each job, independently of traffic.
        await client.query(`DELETE FROM warehouse.background_job_runs WHERE id IN(SELECT id FROM warehouse.background_job_runs WHERE job_name=$1 AND status<>'running' ORDER BY started_at DESC OFFSET 200)`,[name]);
        return {name,runId,leaseSeconds};
      });
    },
    async heartbeatBackgroundJob({name,runId,leaseSeconds=120}){
      assertName(name);const result=await pool.query(`UPDATE warehouse.background_jobs SET heartbeat_at=clock_timestamp(),lease_until=clock_timestamp()+make_interval(secs=>$3) WHERE name=$1 AND run_id=$2 AND status='running'`,[name,runId,leaseSeconds]);return result.rowCount===1;
    },
    async finishBackgroundJob({name,runId},error=null){
      assertName(name);return transaction(async(client)=>{
        const {rows:[job]}=await client.query('SELECT run_id,status FROM warehouse.background_jobs WHERE name=$1 FOR UPDATE',[name]);
        if(!job||job.run_id!==runId||job.status!=='running')return false;
        const code=error?failureCode(error):null,status=error?'failed':'succeeded';
        await client.query(`UPDATE warehouse.background_job_runs SET status=$2,finished_at=clock_timestamp(),error_code=$3 WHERE id=$1 AND status='running'`,[runId,status,code]);
        await client.query(`UPDATE warehouse.background_jobs SET status=$3,lease_until=NULL,heartbeat_at=clock_timestamp(),last_success_at=CASE WHEN $3='succeeded' THEN clock_timestamp() ELSE last_success_at END,last_failure_at=CASE WHEN $3='failed' THEN clock_timestamp() ELSE last_failure_at END,last_failure_code=CASE WHEN $3='failed' THEN $4 ELSE last_failure_code END,consecutive_failures=CASE WHEN $3='failed' THEN consecutive_failures+1 ELSE 0 END WHERE name=$1 AND run_id=$2`,[name,runId,status,code]);return true;
      });
    },
    async listBackgroundJobs(){
      const {rows}=await readClient().query(`SELECT name,status,last_started_at AS "lastStartedAt",last_success_at AS "lastSuccessAt",last_failure_at AS "lastFailureAt",last_failure_code AS "lastFailureCode",heartbeat_at AS "heartbeatAt",lease_until AS "leaseUntil",consecutive_failures AS "consecutiveFailures",skipped_count AS "skippedCount",last_skipped_at AS "lastSkippedAt",(status='running' AND lease_until>clock_timestamp()) AS "inflight" FROM warehouse.background_jobs ORDER BY name`);return rows.map((r)=>({...r,skippedCount:Number(r.skippedCount)}));
    },
    async backgroundJobHistory(name){assertName(name);const {rows}=await readClient().query(`SELECT id,status,started_at AS "startedAt",finished_at AS "finishedAt",error_code AS "errorCode" FROM warehouse.background_job_runs WHERE job_name=$1 ORDER BY started_at DESC LIMIT 30`,[name]);return rows;},
  };
}
