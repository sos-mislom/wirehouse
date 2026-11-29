import crypto from 'node:crypto';
import path from 'node:path';
import {businessError,requiredRecord,currentRecord} from '../domain/accounting.js';
import {requireContext} from '../domain/context-access.js';
import {registerDocument} from '../domain/documents.js';
import {correctReadingPhoto} from '../domain/readings.js';
import {decodeDocumentUpload} from './document-upload.js';

/** One delayed command contains both the actual photo and the versioned edit. */
export async function correctReadingWithPhoto({db,actor,id,body,fileStorage,sanitizeFilename}){
 if(!['admin','manager'].includes(actor.role))throw businessError('Фотографию уточняет инженер или администратор',403);
 const submission=requiredRecord(db,'reading_submissions',id);
 requireContext(db,actor,'readings.review','meters',submission.meterId);
 currentRecord(db,'reading_submissions',id,body.updatedAt);
 if(!body.photo.mimeType.startsWith('image/'))throw businessError('Прикрепите фотографию прибора',415);
 const input={...body.photo,name:body.photo.fileName,category:'photo',links:[{entityType:'meters',entityId:submission.meterId,phase:'general'}]};
 const content=decodeDocumentUpload(input),storedName=crypto.randomUUID()+path.extname(sanitizeFilename(input.fileName)),key=fileStorage.keyFor('documents',storedName),before=structuredClone(db.data);
 let persisted=false;
 try{
  const document=registerDocument(db,actor,input,storedName,content.length,{sha256:crypto.createHash('sha256').update(content).digest('hex')});
  const item=correctReadingPhoto(db,actor,id,{updatedAt:body.updatedAt,reason:body.reason,photoDocumentId:document.id});
  // The central storage validates/scans bytes and owns deferred-COMMIT cleanup.
  await fileStorage.put({key,content,contentType:input.mimeType});persisted=true;
  return item;
 }catch(error){Object.assign(db.data,before);if(persisted)await fileStorage.delete({key});throw error;}
}
