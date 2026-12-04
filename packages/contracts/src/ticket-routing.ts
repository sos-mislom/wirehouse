import type { TicketType } from "./ticket-catalog.js";

export type TicketRoutingOptions = {
  locked: boolean;
  types: TicketType[];
  teams: { id: string; name: string; memberIds: string[] }[];
  reviewers: { id: string; fullName: string; isRequester?: boolean }[];
  assignees: { id: string; fullName: string }[];
  equipment: { id: string; name: string }[];
  services: { id: string; name: string }[];
};
