import crypto from "node:crypto";
import { fixture } from "./fixtures.mjs";
import { ensureTicketTypes } from "../apps/api/src/domain/ticket-catalog.js";

export function routingFixture() {
  const f = fixture();
  ensureTicketTypes(f.db, f.property.id);
  const second = f.db.createUser({fullName:"Механик",email:"mechanic@test.local",password:"test-password-123",role:"worker",propertyId:f.property.id});
  const reviewer = f.db.createUser({fullName:"Принимающий инженер",email:"reviewer@test.local",password:"test-password-123",role:"manager",propertyId:f.property.id});
  const team = {id:crypto.randomUUID(),propertyId:f.property.id,name:"Электрослужба",memberIds:[f.worker.id],active:true,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
  const otherTeam = {...team,id:crypto.randomUUID(),name:"Механическая служба",memberIds:[second.id]};
  f.db.data.service_teams.push(team,otherTeam);
  const ticket = f.db.createTicket({unitId:f.unit.id,tenantId:f.tenant.id,createdBy:f.manager.id,category:"electrical",priority:"medium",title:"Обслужить ворота",description:"Проверить привод ворот",assignedTo:f.worker.id});
  return {...f,second,reviewer,team,otherTeam,ticket};
}
