import crypto from "node:crypto";
import {businessError} from "../domain/accounting.js";
const invalid=()=>businessError("Ссылка недействительна или срок её действия истёк",403,"DOCUMENT_ACCESS_EXPIRED");
export function createDocumentAccess({secret,ttlMs=5*60*1000,clock=()=>Date.now()}) {
  if(!secret || secret.length<32)throw new Error("Document access requires a private signing secret");
  if(ttlMs<=0 || ttlMs>5*60*1000)throw new Error("Document access TTL must not exceed five minutes");
  const key=crypto.createHmac("sha256",secret).update("warehouse:document-access:v1").digest();
  const signature=(text)=>crypto.createHmac("sha256",key).update(text).digest();
  return {
    issue({actor,document}) {
      if(!actor.authSessionId)throw businessError("Для открытия документа войдите в систему заново",401,"SESSION_REQUIRED");
      const expiresAt=clock()+ttlMs;
      const payload=Buffer.from(JSON.stringify({v:1,purpose:"document-file",userId:actor.id,sessionId:actor.authSessionId,documentId:document.id,version:document.version??1,expiresAt,nonce:crypto.randomUUID()})).toString("base64url");
      return {token:payload+"."+signature(payload).toString("base64url"),expiresAt:new Date(expiresAt).toISOString()};
    },
    read(token) {
      if(typeof token!=="string" || token.length>2000 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))throw invalid();
      const [encoded,mac]=token.split("."), supplied=Buffer.from(mac,"base64url"), expected=signature(encoded);
      if(supplied.length!==expected.length || !crypto.timingSafeEqual(supplied,expected))throw invalid();
      let value;try{value=JSON.parse(Buffer.from(encoded,"base64url").toString("utf8"));}catch{throw invalid();}
      if(value.v!==1 || value.purpose!=="document-file" || !Number.isInteger(value.version) || value.version<1 || !Number.isFinite(value.expiresAt) || value.expiresAt<=clock() || value.expiresAt>clock()+ttlMs || ![value.userId,value.sessionId,value.documentId,value.nonce].every((s)=>typeof s==="string"&&/^[a-zA-Z0-9-]{1,100}$/.test(s)))throw invalid();
      return value;
    }
  };
}
