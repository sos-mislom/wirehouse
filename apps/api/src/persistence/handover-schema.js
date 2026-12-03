import { table } from "./schema-table.js";
export const handoverTables = {
  handover_inspections: table({
    text: "id propertyId unitId leaseId title status createdBy requestId requestHash signedBy keysTransferredBy keysComment",
    integer: "revision", jsonb: "participantIds checklist actSnapshot",
    timestamptz: "plannedAt inspectedAt correctedAt signedAt keysTransferredAt createdAt updatedAt",
  }, {
    required: ["propertyId", "unitId", "leaseId", "title", "status", "createdBy", "requestId", "requestHash", "revision", "participantIds", "checklist", "plannedAt", "createdAt", "updatedAt"],
    references: { propertyId: "properties", unitId: "units", leaseId: "leases", createdBy: "users", signedBy: "users", keysTransferredBy: "users" },
    checks: ["revision > 0", "status IN ('planned','inspected','defects','corrected','act_signed','keys_transferred')", "jsonb_typeof(participant_ids)='array'", "jsonb_typeof(checklist)='array'"],
  }),
  handover_defects: table({
    text: "id inspectionId title description checklistItemId status responsibleId ticketId createdBy requestId requestHash resolvedBy verifiedBy",
    timestamptz: "dueAt resolvedAt verifiedAt createdAt updatedAt",
  }, {
    required: ["inspectionId", "title", "description", "status", "createdBy", "requestId", "requestHash", "createdAt", "updatedAt"],
    references: { inspectionId: "handover_inspections", responsibleId: "users", ticketId: "tickets", createdBy: "users", resolvedBy: "users", verifiedBy: "users" },
    checks: ["status IN ('open','resolved','verified')"],
  }),
  handover_documents: table({
    text: "id inspectionId defectId documentId purpose linkedBy", integer: "documentVersion", jsonb: "snapshot", timestamptz: "createdAt",
  }, {
    required: ["inspectionId", "documentId", "purpose", "linkedBy", "documentVersion", "snapshot", "createdAt"],
    references: { inspectionId: "handover_inspections", defectId: "handover_defects", documentId: "entity_documents", linkedBy: "users" },
    checks: ["document_version > 0", "purpose IN ('photo','act','protocol')", "jsonb_typeof(snapshot)='object'"],
  }),
  handover_events: table({
    text: "id inspectionId defectId actorId actorName type reason", integer: "revision", jsonb: "changes", timestamptz: "occurredAt createdAt",
  }, {
    required: ["inspectionId", "actorId", "actorName", "type", "reason", "revision", "changes", "occurredAt", "createdAt"],
    references: { inspectionId: "handover_inspections", defectId: "handover_defects", actorId: "users" },
    checks: ["revision > 0", "jsonb_typeof(changes)='object'"],
  }),
};
