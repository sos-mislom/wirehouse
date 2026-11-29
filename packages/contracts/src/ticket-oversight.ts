import { z } from "zod";
const identity = z.string().min(1).max(128),
  stamp = z.iso.datetime({ offset: true });
export const parentTicketInput = z.strictObject({
  updatedAt: stamp,
  parentId: identity.nullable(),
  kind: z.enum(["parent", "repeat"]),
  reason: z.string().trim().min(1).max(2000),
});
export type TicketClock = {
  dueAt: string | null;
  finishedAt: string | null;
  overdue: boolean;
  overdueMinutes: number;
};
export type TicketSla = {
  tracking: boolean;
  reaction: TicketClock | null;
  completion: TicketClock;
  paused: boolean;
  pauseReason: string | null;
  pauses: {
    state: string;
    startedAt: string;
    endedAt: string | null;
    actorId: string | null;
    reason: string;
  }[];
};
export type RelatedTicket = {
  id: string;
  number: string;
  title: string;
  status: string;
  kind: "parent" | "repeat";
};
export type TicketRelations = {
  parent: RelatedTicket | null;
  children: RelatedTicket[];
};
export type TicketOversightRow = {
  id: string;
  number: string;
  title: string;
  propertyId: string;
  propertyName: string;
  unitId: string;
  unitNumber: string;
  equipmentId: string | null;
  equipmentName: string | null;
  ticketTypeId: string | null;
  ticketTypeTitle: string;
  category: string;
  priority: string;
  status: string;
  sourceChannel?: string;
  teamId: string | null;
  teamName: string | null;
  assignedTo: string | null;
  assignedToName: string | null;
  createdAt: string;
  sla: TicketSla;
  customFields: Record<string, string | number | boolean | null>;
  fieldDefinitions: import("./ticket-catalog.js").TicketFieldDefinition[];
  relations: TicketRelations;
  history: {
    id: string;
    type: string;
    reason: string | null;
    actorName: string | null;
    createdAt: string;
  }[];
};
export type TicketOversightReport = {
  items: TicketOversightRow[];
  summary: {
    total: number;
    reactionOverdue: number;
    completionOverdue: number;
    paused: number;
  };
  repeats: {
    key: string;
    by: "unit" | "equipment" | "category";
    label: string;
    unitId: string | null;
    equipmentId: string | null;
    ticketTypeTitle: string;
    count: number;
    ticketIds: string[];
  }[];
  groups?:Record<'property'|'type'|'status'|'source'|'team'|'assignee',TicketStatisticsGroup[]>;
};
export type TicketStatisticsGroup={id:string;label:string;total:number;new:number;inProgress:number;completed:number;overdue:number};
export const ticketOversightContracts = [
  {
    method: "POST",
    path: /^\/api\/tickets\/[a-zA-Z0-9-]+\/parent$/,
    schema: parentTicketInput,
  },
];
