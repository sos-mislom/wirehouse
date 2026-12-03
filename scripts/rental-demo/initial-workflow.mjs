import { contentHash } from "./identity.mjs";
import {contextCan,entityContext} from "../../apps/api/src/domain/context-access.js";
import {
  saveTerms,
  decideTicket,
  workflowFor,
} from "../../apps/api/src/domain/ticket-workflow.js";

/** Only legal conditions/approval/assignment/waiting/rejection initialization.
 * Work completion never appears without its separate actual evidence flow.
 */
export async function initializeTicketConditions(
  db,
  dataset,
  hydration,
  bootstrap,
) {
  if (
    dataset.namespace !== hydration.namespace ||
    hydration.baseIdentityHash !== bootstrap.baseIdentityHash
  )
    throw Error("INITIAL_WORKFLOW_SCOPE_MISMATCH");
  const administrator = db.getById("users", bootstrap.admin.id);
  if (!administrator || administrator.role !== "admin")
    throw Error("VERIFIED_FIXTURE_ADMIN_REQUIRED");
  const identity = (table, logicalId) => {
    const id = hydration.identities[`${table}/${logicalId}`];
    if (!id || !db.getById(table, id))
      throw Error("INITIAL_WORKFLOW_IDENTITY_MISSING");
    return id;
  };
  const receipts = [];
  if (typeof db.auditPage === "function") {
    for (let offset = 0; ; offset += 500) {
      const page = await db.auditPage({
        entityId: dataset.namespace,
        query: "rental_seed_command",
        limit: 500,
        offset,
      }, { fixtureReceipts: true });
      receipts.push(
        ...page.items.filter(
          (record) => record.action === "rental_seed_command",
        ),
      );
      if (page.items.length < 500) break;
    }
  } else
    receipts.push(
      ...db.data.audit_log.filter(
        (record) =>
          record.action === "rental_seed_command" &&
          record.entityId === dataset.namespace,
      ),
    );
  const saved = new Map(
    receipts.map((record) => [record.changes.key, record.changes]),
  );
  const result = {
    applied: 0,
    preserved: 0,
    outcomes: [],
    performedWorkClaimed: false,
    wholeRequirementsPassed: false,
    externalDelivery: false,
    productionWrites: false,
  };
  const command = (ticket, step, actor, input, invoke) => {
    const key = `${ticket.id}/${step}`,
      definitionHash = contentHash(input),
      id = identity("tickets", ticket.id);
    const old = saved.get(key);
    if (old) {
      if (old.definitionHash !== definitionHash || old.ticketId !== id)
        throw Error("INITIAL_WORKFLOW_RECEIPT_CONFLICT");
      result.preserved++;
      return;
    }
    invoke(id);
    db.audit(
      actor,
      "rental_seed_command",
      "rental_dataset",
      dataset.namespace,
      {
        key,
        definitionHash,
        ticketId: id,
        step,
        origin: "site_fixture",
        performedWorkClaimed: false,
      },
    );
    result.applied++;
  };
  for (const ticket of dataset.records.tickets) {
    const id = identity("tickets", ticket.id);
    const terms = {
      paid: ticket.paid,
      amount: ticket.paid ? ticket.amountMinor / 100 : 0,
      accountId: ticket.accountId
        ? identity("personal_accounts", ticket.accountId)
        : null,
      requireBeforePhoto: ticket.requireBeforePhoto,
      requireAfterPhoto: ticket.requireAfterPhoto,
    };
    command(ticket, "conditions", administrator, terms, () =>
      saveTerms(db, administrator, id, {
        ...terms,
        updatedAt: workflowFor(db, id).updatedAt,
      }),
    );
    // A dispatcher can file a request for a customer. The person who filed
    // it is not necessarily authorized to agree that customer's expenditure.
    const accountContext=terms.accountId ? entityContext(db,"personal_accounts",terms.accountId) : null;
    const payingTenant=accountContext?.leaseIds.length===1 ? db.getById("leases",accountContext.leaseIds[0])?.tenant_id : null;
    const applicant=payingTenant ? db.data.users.find(user=>user.is_active===1 && user.tenant_id===payingTenant && contextCan(db,user,"work.approve","personal_accounts",terms.accountId)) : null;
    if (
      ticket.paid &&
      !["awaiting_approval", "rejected", "registered"].includes(
        ticket.workflowState,
      )
    ) {
      if(!applicant)throw Error("FIXTURE_AUTHORIZED_TENANT_APPROVER_REQUIRED:"+ticket.key);
      command(
        ticket,
        "approve-price",
        applicant,
        { action: "approve", reason: "Согласована стоимость обслуживания" },
        () =>
          decideTicket(db, applicant, id, {
            action: "approve",
            updatedAt: workflowFor(db, id).updatedAt,
            reason: "Согласована стоимость обслуживания",
          }),
      );
    }
    if (ticket.workflowState === "rejected") {
      const reason = "Заявка отозвана после уточнения условий";
      if(ticket.paid&&!applicant)throw Error("FIXTURE_AUTHORIZED_TENANT_APPROVER_REQUIRED:"+ticket.key);
      command(
        ticket,
        "reject-before-work",
        ticket.paid ? applicant : administrator,
        { paid: ticket.paid, reason },
        () =>
          ticket.paid
            ? decideTicket(db, applicant, id, {
                action: "decline",
                reason,
                updatedAt: workflowFor(db, id).updatedAt,
              })
            : db.updateTicket(id, {
                status: "rejected",
                reason,
                updatedBy: administrator.id,
              }),
      );
    } else if (ticket.workflowState === "paused") {
      const reason = "Ожидаем согласование времени доступа в помещение";
      command(
        ticket,
        "wait-for-access",
        administrator,
        { status: "waiting_tenant", reason },
        () =>
          db.updateTicket(id, {
            status: "waiting_tenant",
            reason,
            updatedBy: administrator.id,
          }),
      );
    } else if (
      ticket.assignedTo &&
      !["registered", "awaiting_approval"].includes(ticket.workflowState)
    ) {
      command(
        ticket,
        "accept-assignment",
        administrator,
        { status: "accepted" },
        () =>
          db.updateTicket(id, {
            status: "accepted",
            updatedBy: administrator.id,
          }),
      );
    }
    const current = db.getById("tickets", id),
      workflow = workflowFor(db, id);
    result.outcomes.push({
      logicalId: ticket.id,
      ticketId: id,
      status: current.status,
      state: workflow.state,
      paid: workflow.paid,
      termsVersion: workflow.termsVersion,
      approvedVersion: workflow.approvedVersion,
      targetState: ticket.workflowState,
      targetStateReached: workflow.state === ticket.workflowState,
      performedWorkClaimed: false,
    });
  }
  return result;
}
