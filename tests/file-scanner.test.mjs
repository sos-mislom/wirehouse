import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import {once} from "node:events";
import crypto from "node:crypto";
import {createUploadValidator} from "../apps/api/src/services/file-scanner.js";

async function clamd(t,respond) {
 const requests=[];const server=net.createServer(socket=>{
  let bytes=Buffer.alloc(0);socket.on("error",()=>{});socket.on("data",chunk=>{
   bytes=Buffer.concat([bytes,chunk]);if(bytes.length<10)return;
   assert.equal(bytes.subarray(0,10).toString(),"zINSTREAM\0");
   const parts=[];let offset=10;
   for(;;){if(bytes.length<offset+4)return;const n=bytes.readUInt32BE(offset);offset+=4;if(n===0){requests.push(Buffer.concat(parts));respond(socket,requests.at(-1));return;}if(bytes.length<offset+n)return;parts.push(bytes.subarray(offset,offset+n));offset+=n;}
  });
 });server.listen(0,"127.0.0.1");await once(server,"listening");
 t.after(async()=>{server.closeAllConnections?.();await new Promise(r=>server.close(r));});
 return {requests,scan:createUploadValidator({fileScanDriver:"clamav",clamavHost:"127.0.0.1",clamavPort:server.address().port,fileScanTimeoutMs:500})};
}
test("INSTREAM sends exact bytes without a filename and accepts only an explicit clean verdict",async t=>{
 const {requests,scan}=await clamd(t,s=>s.end("stream: OK\0"));const content=crypto.randomBytes(150000);
 const result=await scan({content,fileName:"private-contract.pdf"});
 assert.deepEqual(requests,[content]);assert.equal(result.scanStatus,"clean");assert.equal(result.sha256,crypto.createHash("sha256").update(content).digest("hex"));
});
test("Malware, scanner errors, truncated replies and deadlines fail closed",async t=>{
 for(const reply of ["stream: Eicar-Signature FOUND\0","INSTREAM size limit exceeded. ERROR\0","stream: OK"]){
  await t.test(reply.includes("FOUND")?"malware":reply.endsWith("OK")?"truncated":"engine error",async t=>{
   const {scan}=await clamd(t,s=>s.end(reply));await assert.rejects(scan({content:Buffer.from("sample")}),e=>e.code===(reply.includes("FOUND")?"FILE_INFECTED":"FILE_SCAN_UNAVAILABLE"));
  });
 }
 await t.test("deadline",async t=>{const {scan}=await clamd(t,()=>{});await assert.rejects(scan({content:Buffer.from("sample")}),e=>e.code==="FILE_SCAN_UNAVAILABLE");});
});
test("Disabled scanning is reported honestly; empty/oversize files are not accepted",async()=>{
 const scan=createUploadValidator({fileScanDriver:"off",fileScanMaxBytes:5});
 assert.equal((await scan({content:Buffer.from("valid")})).scanStatus,"not_configured");
 await assert.rejects(scan({content:Buffer.alloc(0)}),e=>e.code==="FILE_TOO_LARGE");
 await assert.rejects(scan({content:Buffer.alloc(6)}),e=>e.code==="FILE_TOO_LARGE");
});
