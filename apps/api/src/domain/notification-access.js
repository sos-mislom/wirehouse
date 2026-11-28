import { contextCan } from "./context-access.js";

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
