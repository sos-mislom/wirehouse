import {parseJsonBody} from '../http/body.js';
import {exportReport} from '../domain/report-exports.js';
export function createReportExportRoutes({db,requireAuth,ok,json}){return async(request,response,url)=>{
 const match=url.pathname.match(/^\/api\/reports\/(access|readings|integration|integration-issues|ticket-deadlines|ticket-summary|ticket-repeats)\/export$/);
 if(!match||request.method!=='POST')return false;const actor=requireAuth(request,response);if(!actor)return true;
 try{const input=await parseJsonBody(request),file=await exportReport(db,actor,match[1],input);response.setHeader('Cache-Control','private, no-store');ok(response,{fileName:file.fileName,mimeType:file.mimeType,contentBase64:file.content.toString('base64')});}
 catch(error){json(response,error.status??500,{error:error.status?error.message:'Не удалось сформировать отчёт',code:error.code??'REPORT_EXPORT_FAILED'});}return true;
};}
