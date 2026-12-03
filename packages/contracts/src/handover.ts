import { z } from "zod";
import { identity } from "./accounting.ts";

const text = z.string().trim().min(1).max(300);
const note = z.string().trim().max(4000);
const reason = note.min(1);
const time = z.iso.datetime({ offset: true });
const revision = z.number().int().positive();
const participantIds = z.array(identity).min(1).max(100).refine(ids => new Set(ids).size === ids.length);
const document = z.strictObject({ documentId: identity, version: z.number().int().positive() });
export const handoverStatuses = ["planned", "inspected", "defects", "corrected", "act_signed", "keys_transferred"] as const;
export const handoverCreate = z.strictObject({
  requestId: z.uuid(), unitId: identity, leaseId: identity, title: text,
  plannedAt: time, participantIds,
  checklist: z.array(z.strictObject({ label: text, required: z.boolean().default(true) })).min(1).max(100),
});
export const handoverUpdate = z.strictObject({ revision, reason, title: text, plannedAt: time, participantIds });
export const handoverChecklist = z.strictObject({
  revision, reason,
  answers: z.array(z.strictObject({ id: identity, result: z.enum(["ok", "defect", "not_applicable"]), comment: note.default("") })).min(1).max(100).refine(items => new Set(items.map(item => item.id)).size === items.length),
});
const transitionBase = { revision, reason, occurredAt: time };
export const handoverTransition = z.discriminatedUnion("action", [
  z.strictObject({ ...transitionBase, action: z.literal("inspect") }),
  z.strictObject({ ...transitionBase, action: z.literal("correct") }),
  z.strictObject({ ...transitionBase, action: z.literal("sign_act"), document }),
  z.strictObject({ ...transitionBase, action: z.literal("transfer_keys"), comment: reason }),
]);
export const handoverDefectCreate = z.strictObject({
  revision, requestId: z.uuid(), title: text, description: note.default(""),
  checklistItemId: identity.nullable().default(null), responsibleId: identity.nullable().default(null),
  dueAt: time.nullable().default(null), documents: z.array(document).max(20).default([]),
});
export const handoverDefectUpdate = z.strictObject({
  revision, reason, title: text, description: note.default(""),
  responsibleId: identity.nullable(), dueAt: time.nullable(),
  ticketId: identity.nullable(), documents: z.array(document).max(20).default([]),
});
export const handoverDefectTransition = z.strictObject({
  revision, reason, occurredAt: time, action: z.enum(["resolve", "verify", "reopen"]),
});
export const handoverDefectTicket = z.strictObject({ revision, reason });
export const handoverProtocolCreate = z.strictObject({ revision });
export const handoverContracts = [
  { method: "POST", path: /^\/api\/handovers\/[a-zA-Z0-9-]+\/protocol$/, schema: handoverProtocolCreate },
  { method: "POST", path: /^\/api\/handovers\/[a-zA-Z0-9-]+\/defects\/[a-zA-Z0-9-]+\/ticket$/, schema: handoverDefectTicket },
  { method: "POST", path: /^\/api\/handovers$/, schema: handoverCreate },
  { method: "PUT", path: /^\/api\/handovers\/[a-zA-Z0-9-]+$/, schema: handoverUpdate },
  { method: "PUT", path: /^\/api\/handovers\/[a-zA-Z0-9-]+\/checklist$/, schema: handoverChecklist },
  { method: "POST", path: /^\/api\/handovers\/[a-zA-Z0-9-]+\/transitions$/, schema: handoverTransition },
  { method: "POST", path: /^\/api\/handovers\/[a-zA-Z0-9-]+\/defects$/, schema: handoverDefectCreate },
  { method: "PUT", path: /^\/api\/handovers\/[a-zA-Z0-9-]+\/defects\/[a-zA-Z0-9-]+$/, schema: handoverDefectUpdate },
  { method: "POST", path: /^\/api\/handovers\/[a-zA-Z0-9-]+\/defects\/[a-zA-Z0-9-]+\/transitions$/, schema: handoverDefectTransition },
];
