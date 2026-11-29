import {parseDto} from '../http/body.js';
import {indexedSearchQuery} from '../../../../packages/contracts/src/indexed-search.ts';
export function createIndexedSearchRoutes({db,requireAuth,ok,json}){return async(request,response,url)=>{
  if(url.pathname!=='/api/search'||request.method!=='GET')return false;
  const actor=requireAuth(request,response);if(!actor)return true;
  try{const query=parseDto(indexedSearchQuery,Object.fromEntries(url.searchParams));ok(response,await db.indexedSearch(actor,query));}
  catch(e){json(response,e.status??500,{error:e.status?e.message:'Поиск временно недоступен',code:e.code??'SEARCH_UNAVAILABLE',...(e.fields?{fields:e.fields}:{})});}return true;
};}
