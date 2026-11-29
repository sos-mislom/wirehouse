import net from "node:net";
import crypto from "node:crypto";
import {once} from "node:events";
import {config} from "../config.js";
import {businessError} from "../domain/accounting.js";
import { callWithIntegrationCircuit } from "../domain/integration-circuit.js";

const unavailable=()=>businessError("Проверка файла временно недоступна. Повторите загрузку позже",503,"FILE_SCAN_UNAVAILABLE");

/** clamd INSTREAM: the original filename and any credentials never leave us. */
export function createUploadValidator({fileScanDriver="off",clamavHost="127.0.0.1",clamavPort=3310,fileScanTimeoutMs=30000,fileScanMaxBytes=100*1024*1024}={}) {
 if(!["off","clamav"].includes(fileScanDriver))throw Error("FILE_SCAN_DRIVER must be off or clamav");
 if(!Number.isInteger(clamavPort)||clamavPort<1||clamavPort>65535||!Number.isFinite(fileScanTimeoutMs)||fileScanTimeoutMs<20||fileScanTimeoutMs>120000||!Number.isSafeInteger(fileScanMaxBytes)||fileScanMaxBytes<1)throw Error("Invalid file scanner limits");
 return async({content,mimeType="",fileName=""})=>{
  if(!Buffer.isBuffer(content)||content.length<1||content.length>fileScanMaxBytes)throw businessError("Размер файла превышает допустимый",413,"FILE_TOO_LARGE");
  const sha256=crypto.createHash("sha256").update(content).digest("hex");
  if(fileScanDriver==="off")return{sha256,scanStatus:"not_configured"};
  const socket=net.createConnection({host:clamavHost,port:clamavPort});
  const verdict=new Promise((resolve,reject)=>{
   let response=Buffer.alloc(0),settled=false;
   const fail=()=>{if(!settled){settled=true;reject(unavailable());}};
   socket.on("error",fail);socket.on("end",fail);socket.on("close",fail);
   socket.on("data",chunk=>{
    response=Buffer.concat([response,chunk]);
    if(response.length>2048){fail();socket.destroy();return;}
    const boundary=response.indexOf(0);if(boundary<0)return;
    if(settled)return;settled=true;
    const message=response.subarray(0,boundary).toString("utf8");
    if(message==="stream: OK")resolve();
    else if(/^stream: .+ FOUND$/.test(message))reject(businessError("Файл отклонён проверкой безопасности",422,"FILE_INFECTED"));
    else reject(unavailable());
   });
  });
  // A verdict can reject while write() is still awaiting backpressure.
  // Observe it immediately and handle it below once the sender is stopped.
  verdict.catch(()=>{});
  const deadline=setTimeout(()=>socket.destroy(unavailable()),fileScanTimeoutMs);
  try {
   await once(socket,"connect");
   const send=async data=>{if(socket.destroyed)throw unavailable();if(!socket.write(data))await once(socket,"drain");};
   await send(Buffer.from("zINSTREAM\0"));
   for(let offset=0;offset<content.length;offset+=64*1024){const chunk=content.subarray(offset,offset+64*1024),size=Buffer.alloc(4);size.writeUInt32BE(chunk.length);await send(size);await send(chunk);}
   await send(Buffer.alloc(4));await verdict;
   return{sha256,scanStatus:"clean"};
  } catch(error){if(error?.code==="FILE_INFECTED")throw error;throw unavailable();}
  finally{clearTimeout(deadline);socket.destroy();}
 };
}

export const validateUploadedFile=createUploadValidator(config);
export async function validateGuardedUploadedFile(db,input){
 if(config.fileScanDriver==='off')return validateUploadedFile(input);
 return callWithIntegrationCircuit(db,'file_scanner','default',signal=>{
  if(signal.aborted)throw unavailable();
  return validateUploadedFile(input);
 },{classifyError:error=>['FILE_INFECTED','FILE_TOO_LARGE'].includes(error?.code)?null:'NETWORK_ERROR'});
}
export async function fileScanReadiness(){
 if(config.fileScanDriver==="off")return{ok:false,status:"not_configured",message:"Проверка загружаемых файлов не подключена"};
 try{await validateUploadedFile({content:Buffer.from("Warehouse scanner readiness\n")});return{ok:true,status:"clamav",message:"Проверка загружаемых файлов доступна"};}
 catch{return{ok:false,status:"unavailable",message:"Сервис проверки файлов недоступен; загрузка приостановлена"};}
}
