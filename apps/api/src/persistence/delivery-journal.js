import { WarehouseDatabase } from "../database.js";
import { WRITE_LOCK } from "./pool.js";
import { loadRows, flushDeliveryJournal } from "./rows.js";
import { notificationAccess } from "./read-profiles.js";
import { decodeRow } from "./schema.js";
import { appendAudit } from "./audit.js";

// Hold the same transaction lock as requestScope for each state transition.
// Network I/O is outside this transaction. Never claim a 'sending' job again.
export async function withDeliveryJournal(pool, operation, fn, publish) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN; SET LOCAL lock_timeout = '10s'");
    await client.query("SELECT pg_advisory_xact_lock($1,$2)", WRITE_LOCK);
    const result = await updateJournal(client, operation, fn, publish);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function updateJournal(client, operation, fn, publish) {
  const select = async (name, where, args = []) => {
    const { rows } = await client.query(`SELECT * FROM warehouse.${name} WHERE ${where}`, args);
    return rows.map(row => decodeRow(name, row));
  };
  let deliveries, attempts = [], context = {};
  if (operation === "claim") {
    deliveries = await select("notification_deliveries",
      "status='pending' AND channel IN ('email','push') ORDER BY _sequence LIMIT 1");
    if (!deliveries.length) return null;
    const delivery = deliveries[0];
    context = await loadRows(client, { collections: notificationAccess });
    context.notification_events = await select("notification_events", "id=$1", [delivery.notification_id]);
    context.notification_preferences = await select("notification_preferences", "user_id=$1", [delivery.recipient_user_id]);
  } else {
    if (operation === "recover") {
      const cutoff = new Date(Date.now() - 5 * 60_000).toISOString();
      attempts = await select("notification_attempts", "status='sending' AND created_at<$1 ORDER BY _sequence", [cutoff]);
    } else if (operation?.attemptId) {
      attempts = await select("notification_attempts", "id=$1 AND status='sending'", [operation.attemptId]);
    } else throw new Error("Invalid delivery operation");
    if (!attempts.length) return null;
    deliveries = await select("notification_deliveries", "id=ANY($1::text[])", [attempts.map(row => row.deliveryId)]);
  }
  const before = { notification_deliveries: deliveries, notification_attempts: attempts, audit_log: [] };
  const domain = new WarehouseDatabase(before);
  const journal = { ...domain.data };
  Object.assign(domain.data, context);
  const result = await fn(domain);
  appendAudit(before, journal, { source: "notification-delivery" });
  if (await flushDeliveryJournal(client, before, journal)) {
    // Transport receipts only affect the admin delivery journal and audit.
    await publish(client, ["audit"]);
  }
  return result;
}
