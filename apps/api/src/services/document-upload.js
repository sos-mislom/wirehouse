import {businessError} from "../domain/accounting.js";
import {config} from "../config.js";
import {requireUploadMime} from "./upload-policy.js";
// 1C wraps Base64String output with CR/LF. Only authenticated source documents
// accept that transport representation; decoded bytes retain the strict checks.
export function decodeSourceDocumentUpload(body,maxBytes,policy=config.uploadPolicies.sourceDocuments) {
  return decodeUpload({...body,contentBase64:typeof body.contentBase64==="string" ? body.contentBase64.replace(/[\r\n]/g,"") : body.contentBase64},maxBytes,policy);
}
export function decodeDocumentUpload(body,maxBytes,policy=config.uploadPolicies.documents) {
  return decodeUpload(body,maxBytes,policy);
}
function decodeUpload(body,maxBytes,policy) {
  requireUploadMime(policy,body.mimeType);
  const limit=maxBytes===undefined ? policy.maxBytes : Math.min(maxBytes,policy.maxBytes);
  if(!Number.isSafeInteger(limit)||limit<1)throw Error('Invalid document upload limit');
  if(typeof body.contentBase64!=="string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.contentBase64))throw businessError("Некорректное содержимое файла");
  if(body.contentBase64.length>Math.ceil(limit/3)*4)throw businessError("Размер файла превышает допустимый",413,"FILE_TOO_LARGE");
  const content=Buffer.from(body.contentBase64,"base64");
  if(!content.length || content.toString("base64")!==body.contentBase64)throw businessError("Некорректное содержимое файла");
  if(content.length>limit)throw businessError("Размер файла превышает допустимый",413,"FILE_TOO_LARGE");
  const signatures={
   "image/jpeg":content[0]===255&&content[1]===216&&content[2]===255,
   "image/png":content.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
   "image/webp":content.toString("ascii",0,4)==="RIFF"&&content.toString("ascii",8,12)==="WEBP",
   "application/pdf":content.toString("ascii",0,5)==="%PDF-",
   "application/vnd.openxmlformats-officedocument.wordprocessingml.document":content[0]===0x50&&content[1]===0x4b&&content[2]===3&&content[3]===4,
   "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":content[0]===0x50&&content[1]===0x4b&&content[2]===3&&content[3]===4,
   "text/plain":!content.includes(0),"application/dxf":!content.includes(0),"image/vnd.dxf":!content.includes(0),
  };
  if(!Object.hasOwn(signatures,body.mimeType))throw businessError("Формат файла не поддерживается",415);
  if(!signatures[body.mimeType])throw businessError("Содержимое не соответствует формату файла",415,"FILE_SIGNATURE_MISMATCH");
  if(body.category==="photo"&&!body.mimeType.startsWith("image/"))throw businessError("Для фотографии нужен файл изображения");
  return content;
}
