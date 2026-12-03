import { contextCan } from "./context-access.js";
import { canReadDocument } from "./documents.js";
import { canReadAnnouncement } from './announcements.js';
import { canReadHandover } from './handover.js';

export function handoverEventTarget(event) {
  const expected = { handover_scheduled: "planned", handover_ready: "corrected" }[event?.type];
  if (!expected || event.entity_type !== "lease") return null;
  const match = event.dedupe_key?.match(/^handover:([a-f0-9-]{36}):[1-9]\d*:(planned|corrected)$/);
  return match && match[2] === expected ? match[1] : null;
}

export function canReadStatementNotification(db, actor, statement) {
  const account = db.getById("personal_accounts", statement.accountId);
  return Boolean(
    account &&
    contextCan(db, actor, "finance.read", "personal_accounts", account.id) &&
    contextCan(
      db,
      actor,
      "finance.read",
      "personal_accounts",
      account.id,
      undefined,
      `${statement.period}-01`,
    ),
  );
}

// A saved delivery is an event history, not a permanent grant to its object.
// Recheck the recipient's current scope before exposing its content or target.
export function canReadReadingNotification(db, actor, submission) {
  const meter = db.getById("meters", submission.meterId);
  if (
    !meter ||
    !contextCan(
      db,
      actor,
      "workspace.read",
      "meters",
      meter.id,
      undefined,
      submission.createdAt.slice(0, 10),
    )
  )
    return false;
  if (actor.role === "worker")
    return (
      meter.responsibleId === actor.id || submission.submittedBy === actor.id
    );
  if (actor.role !== "tenant") return true;
  return (
    submission.submittedBy === actor.id ||
    Boolean(
      submission.accountId &&
      contextCan(
        db,
        actor,
        "workspace.read",
        "personal_accounts",
        submission.accountId,
        undefined,
        submission.createdAt.slice(0, 10),
      ),
    )
  );
}

export function canReadNotification(db, actor, notification) {
  if (actor.is_active !== 1) return false;
  if (["handover_scheduled", "handover_ready"].includes(notification.type)) {
    const delivery = db.data.notification_deliveries.find(item => item.id === notification.id);
    const stored = db.getById("notification_events", delivery?.notification_id ?? notification.id);
    if (delivery && delivery.recipient_user_id !== actor.id) return false;
    const target = handoverEventTarget(stored);
    const inspection = target && db.getById("handover_inspections", target);
    return Boolean(stored && stored.type === notification.type && stored.entity_type === "lease" &&
      stored.entity_id === notification.entityId && inspection?.leaseId === stored.entity_id &&
      canReadHandover(db, actor, inspection));
  }
  if (notification.audience === "internal" && actor.role === "tenant")
    return false;
  if (notification.commentId) {
    const comment = db.getById("ticket_comments", notification.commentId);
    if (
      !comment ||
      comment.ticket_id !== notification.entityId ||
      (comment.audience === "internal" && actor.role === "tenant")
    )
      return false;
  }
  if (notification.entityType === "account_statement") {
    const statement = db.getById("account_statements", notification.entityId);
    return Boolean(
      statement && canReadStatementNotification(db, actor, statement),
    );
  }
  if (notification.entityType === "document")
    return canReadDocument(db, actor, notification.entityId);
  if(notification.entityType==='announcement')return canReadAnnouncement(db,actor,db.getById('announcements',notification.entityId));
  if (notification.entityType === "ticket")
    return Boolean(
      db.getById("tickets", notification.entityId) &&
      contextCan(db, actor, "workspace.read", "tickets", notification.entityId),
    );
  if (notification.entityType === "reading_submission") {
    const submission = db.getById("reading_submissions", notification.entityId);
    return Boolean(
      submission && canReadReadingNotification(db, actor, submission),
    );
  }
  const table = { lease: "leases", unit: "units" }[notification.entityType];
  if (table)
    return Boolean(
      db.getById(table, notification.entityId) &&
      contextCan(db, actor, "workspace.read", table, notification.entityId),
    );
  // Unknown targets must never become links or disclose stale scoped content.
  return false;
}
