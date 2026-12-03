export type FieldCommandKind = 'ticket-update'|'maintenance-change'|'ticket-terms'|'reading-review'|'reading-photo'|'reading-period'|'operation-create'|'operation-update'|'document-version';
export type FieldCommand = {kind:FieldCommandKind;id?:string;operation?:'equipment'|'meters'|'plans'|'expenses'|'services'};
/** Only explicit field-work commands, never authentication, secrets or exports. */
export function fieldCommand(method:string,path:string):FieldCommand|null{
 let match:RegExpMatchArray|null;
 if(method==='PUT'&&(match=path.match(/^\/api\/tickets\/([a-zA-Z0-9-]+)$/)))return{kind:'ticket-update',id:match[1]};
 if(method==='POST'&&(match=path.match(/^\/api\/tickets\/([a-zA-Z0-9-]+)\/workflow\/terms$/)))return{kind:'ticket-terms',id:match[1]};
 if(method==='POST'&&(match=path.match(/^\/api\/maintenance\/tickets\/([a-zA-Z0-9-]+)\/change$/)))return{kind:'maintenance-change',id:match[1]};
 if(method==='POST'&&(match=path.match(/^\/api\/readings\/submissions\/([a-zA-Z0-9-]+)\/review$/)))return{kind:'reading-review',id:match[1]};
 if(method==='PUT'&&(match=path.match(/^\/api\/readings\/submissions\/([a-zA-Z0-9-]+)\/photo$/)))return{kind:'reading-photo',id:match[1]};
 if(method==='POST'&&path==='/api/readings/periods')return{kind:'reading-period'};
 if((match=path.match(/^\/api\/operations\/(equipment|meters|plans|expenses|services)(?:\/([a-zA-Z0-9-]+))?$/))&&((method==='POST'&&!match[2])||(method==='PUT'&&match[2])))return{kind:method==='POST'?'operation-create':'operation-update',id:match[2],operation:match[1] as FieldCommand['operation']};
 if(method==='POST'&&(match=path.match(/^\/api\/documents\/([a-zA-Z0-9-]+)\/versions$/)))return{kind:'document-version',id:match[1]};
 return null;
}
export function queueableFieldCommand(method:string,path:string,body:unknown):boolean{
 const command=fieldCommand(method,path);if(!command)return false;
 if(!body||typeof body!=='object'||Array.isArray(body))return false;
 const input=body as Record<string,unknown>;
 // A delayed edit must keep the version the person actually saw offline.
 if(['ticket-update','maintenance-change','ticket-terms','reading-review','reading-photo','operation-update','document-version'].includes(command.kind)&&
    (typeof input.updatedAt!=='string'||!Number.isFinite(Date.parse(input.updatedAt))))return false;
 return true;
}
/** Versions advance only after a successful earlier command on this same record. */
export function fieldCommandVersionScope(method:string,path:string):string|null{
 const decision=method==='POST'&&path.match(/^\/api\/tickets\/([a-zA-Z0-9-]+)\/workflow\/decision$/);
 if(decision)return 'workflow:'+decision[1];
 const command=fieldCommand(method,path);if(!command?.id)return null;
 if(command.kind==='ticket-update'||command.kind==='maintenance-change')return 'ticket:'+command.id;
 if(command.kind==='ticket-terms')return 'workflow:'+command.id;
 if(command.kind==='reading-photo'||command.kind==='reading-review')return 'reading:'+command.id;
 if(command.kind==='operation-update')return 'operation:'+command.operation+':'+command.id;
 return null;
}
