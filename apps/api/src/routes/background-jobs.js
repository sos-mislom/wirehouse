import {hasPermission} from '../../../../packages/contracts/src/permissions.ts';
import {backgroundJobNames} from '../persistence/background-jobs.js';
export function createBackgroundJobsRoutes({db,requireAuth,ok,json}){return async(request,response,url)=>{
  if(url.pathname!=='/api/background-jobs'||request.method!=='GET')return false;
  const actor=requireAuth(request,response);if(!actor)return true;
  if(actor.role!=='admin'&&!hasPermission(actor,'audit.read')){json(response,403,{error:'Нет доступа к журналу заданий',code:'BACKGROUND_JOBS_FORBIDDEN'});return true;}
  const name=url.searchParams.get('name');
  if(name&&!backgroundJobNames.includes(name)){json(response,400,{error:'Задание не найдено',code:'BACKGROUND_JOB_INVALID'});return true;}
  ok(response,{items:await db.listBackgroundJobs(),history:name?await db.backgroundJobHistory(name):[]});return true;
};}
