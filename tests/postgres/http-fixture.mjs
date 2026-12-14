import net from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {postgresFixture} from "./helpers.mjs";
import {createFixtureAccessToken} from "../session-fixtures.mjs";

export async function startBusinessHttp(t,f,{env={},startupTimeoutMs=30000}={}) {
 if(!Number.isSafeInteger(startupTimeoutMs)||startupTimeoutMs<1000||startupTimeoutMs>120000)throw Error('Bounded HTTP fixture startup timeout required');
 const pg=await postgresFixture(f.db.data),secret="owned-business-http-fixture-secret-20261129";
 const socket=net.createServer().listen(0,"127.0.0.1");await once(socket,"listening");
 const port=socket.address().port;await new Promise(r=>socket.close(r));
 const child=spawn(process.execPath,["apps/api/src/index.js"],{cwd:process.cwd(),stdio:["ignore","pipe","pipe"],env:{...process.env,DATABASE_URL:pg.url,JWT_ACCESS_SECRET:secret,API_HOST:"127.0.0.1",API_PORT:String(port),EXCHANGE_ENVIRONMENT:"test",NODE_ENV:"test",REDIS_URL:"",SERVE_WEB:"false",NOTIFICATION_CHANNELS:"in_app",SMTP_HOST:"",TELEGRAM_BOT_TOKEN:"",VK_GROUP_TOKEN:"",FCM_SERVICE_ACCOUNT_JSON:"",FCM_SERVICE_ACCOUNT_FILE:"",APNS_PRIVATE_KEY:"",APNS_PRIVATE_KEY_FILE:"",WAREHOUSE_DOCUMENTS_PATH:`${f.dir}/documents`,WAREHOUSE_TICKET_ATTACHMENTS_PATH:`${f.dir}/tickets`,...env}});
 let logs="";child.stdout.on("data",d=>logs+=d);child.stderr.on("data",d=>logs+=d);
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,"exit");}await pg.cleanup();});
 const base=`http://127.0.0.1:${port}`;
 const startedAt=performance.now();let attempts=0,lastHealthStatus=null,lastHealthError=null;
 for(let ready=false,deadline=startedAt+startupTimeoutMs;!ready;){
  if(child.exitCode!==null||child.signalCode!==null||performance.now()>deadline)throw Error('HTTP fixture startup failed '+JSON.stringify({pid:child.pid,port,exitCode:child.exitCode,signalCode:child.signalCode,elapsedMs:Math.round(performance.now()-startedAt),attempts,lastHealthStatus,lastHealthError,stdoutOrStderrPresent:Boolean(logs)}));
  attempts++;
  ready=await fetch(base+"/health",{signal:AbortSignal.timeout(Math.min(1500,Math.max(1,deadline-performance.now())))})
   .then(r=>{lastHealthStatus=r.status;lastHealthError=null;return r.ok;})
   .catch(error=>{lastHealthError=error.cause?.code??error.code??error.name;return false;});
  if(!ready)await new Promise(r=>setTimeout(r,100));
 }
 const call=async(route,user,method="GET",body,key)=>{const r=await fetch(base+route,{method,headers:{"Content-Type":"application/json",...(user?{Authorization:`Bearer ${typeof user==="string"?user:createFixtureAccessToken({sub:user.id,role:user.role},secret)}`} :{}),...(key?{"Idempotency-Key":key}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:r.status,body:await r.json(),replayed:r.headers.get("idempotent-replayed")};};
 return{pg,base,call,secret,child};
}
