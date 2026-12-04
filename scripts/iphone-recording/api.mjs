import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {randomUUID} from 'node:crypto';
import {fixture} from '../../tests/fixtures.mjs';
import {startBusinessHttp} from '../../tests/postgres/http-fixture.mjs';
import {createFixtureAccessToken,fixtureSessionId} from '../../tests/session-fixtures.mjs';
const sandbox = process.env.CAPTURE_DIR;
if (!sandbox || !['localhost','127.0.0.1'].includes(new URL(process.env.TEST_POSTGRES_URL).hostname)) throw Error('A local fixture is required');
const f = fixture();
const admin = f.db.getById('users', f.admin.id);
const actor = f.db.getById('users', f.manager.id);
admin.full_name='Анна Рябова'; actor.full_name='Алексей Орлов';
f.db.getById('users', f.worker.id).full_name='Иван Никитин';
f.db.getById('properties', f.property.id).name='Северный склад';
f.db.getById('units', f.unit.id).number='А-101';
f.db.getById('tenants', f.tenant.id).name='ООО «Меридиан»';
for(const [title,category,priority,description] of [
 ['Освещение в зоне погрузки','electrical','urgent','В секции А погасли два светильника. Проверьте освещение перед вечерней сменой.'],
 ['Осмотр ворот секции Б','other','medium','Проверьте плавность хода секционных ворот.'],
 ['Регулировка вентиляции','other','medium','Уточните режим работы вентиляции на складе.'],
]) {
 const ticket=f.db.createTicket({title,category,priority,description,unitId:f.unit.id,createdBy:f.admin.id,tenantId:f.tenant.id,leaseId:f.lease.id,assignedTo:f.worker.id});
 if(priority==='urgent') {
  f.db.createTicketComment({ticketId:ticket.id,authorId:f.worker.id,content:'Проверил линию. Два светильника нужно заменить.'});
  f.db.createTicketComment({ticketId:ticket.id,authorId:f.manager.id,content:'Согласовано. Сообщите, когда освещение восстановят.'});
 }
}
const cleanup=[];
const api=await startBusinessHttp({after:fn=>cleanup.push(fn)}, f, {env:{AUTH_ALLOWED_ORIGINS:'capacitor://localhost,https://localhost,http://localhost'}});
const target=new URL(api.base);
const token=createFixtureAccessToken({sub:f.manager.id,role:'manager'},api.secret);
const session={token,userId:f.manager.id,sessionId:fixtureSessionId(f.manager.id),refreshToken:randomUUID(),expiresAt:new Date((JSON.parse(Buffer.from(token.split('.')[1],'base64url')).exp)*1000).toISOString()};
const prefix='/__presentation/';
const server=https.createServer({key:fs.readFileSync(sandbox+'/tls.key'),cert:fs.readFileSync(sandbox+'/tls.crt')},(req,res)=>{
 if(req.url.startsWith(prefix)){
  res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Cache-Control','no-store');
  const step = req.url.slice(prefix.length);
  if(/^ack-(dashboard|record|discussion|notifications)$/.test(step)){res.end(fs.existsSync(sandbox+'/'+step)?'ack':'wait');return}
  if(step==='session'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(session));return}
  if(/^(ready|go|dashboard|record|discussion|notifications|done|failed-[a-z-]+)$/.test(step)){
   if(step==='go') res.end(fs.existsSync(sandbox+'/go')?'go':'wait');
   else {fs.appendFileSync(sandbox+'/steps',step+'\n');res.end('ok')}
   return;
  }
  res.writeHead(404).end();return;
 }
 const next=http.request(new URL(req.url,api.base),{method:req.method,headers:{...req.headers,'x-forwarded-proto':'https'}},out=>{res.writeHead(out.statusCode,out.headers);out.pipe(res)});
 next.on('error',()=>res.writeHead(502).end());req.pipe(next);
});
server.on('upgrade',(req,socket,head)=>{
 const upstream=net.connect(Number(target.port),'127.0.0.1',()=>{upstream.write([req.method+' '+req.url+' HTTP/1.1',...Object.entries({...req.headers,'x-forwarded-proto':'https'}).map(([k,v])=>k+': '+v),'',''].join('\r\n'));if(head.length)upstream.write(head);socket.pipe(upstream);upstream.pipe(socket)});
 upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
});
server.listen(9443,'127.0.0.1',()=>fs.writeFileSync(sandbox+'/backend-ready','ok'));
process.on('SIGTERM',async()=>{server.closeAllConnections();server.close();for(const fn of cleanup) await fn();f.cleanup();process.exit(0)});
