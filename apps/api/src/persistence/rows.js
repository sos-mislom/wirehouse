import { assertBusinessReferences } from "../domain/integrity.js";
import { isDeepStrictEqual } from "node:util";
import {
  tables,
  emptyData,
  quote,
  relation,
  rowKey,
  encodeRow,
  decodeRow,
} from "./schema.js";

export async function loadRows(
  client,
  {
    auditLimit = null,
    collections = Object.keys(tables),
    floorplanRead,
    operationsView = false,
    retainReadingPhotoHistory = false,
    inboxUserId,
    appendDeliveriesOnly = false,
  } = {},
) {
  const names = [...new Set(collections)];
  for (const name of names)
    if (!Object.hasOwn(tables, name))
      throw new Error(`Unknown collection: ${name}`);
  if (!names.length) return {};
  // Comments create new deliveries and checklist edits never edit old ones.
  // Keep the event index for deduplication. Never diff against a partial set
  // of old deliveries: this path can only append (see flushRows).
  if (appendDeliveriesOnly) {
    const data = await loadRows(client, {
      auditLimit, retainReadingPhotoHistory,
      collections: names.filter(name => !deliveryHistory.has(name)),
    });
    for (const name of deliveryHistory) data[name] = [];
    return data;
  }
  if (inboxUserId !== undefined) {
    const deliveries = "channel = 'in_app' AND recipient_user_id = $1";
    const filters = new Map([
      ["notification_deliveries", deliveries],
      ["notification_events", `id IN (SELECT notification_id FROM warehouse.notification_deliveries WHERE ${deliveries})`],
      ["notification_reads", "user_id = $1"],
    ]);
    const data = await loadRows(client, {
      collections: names.filter(name => !filters.has(name)),
      auditLimit, retainReadingPhotoHistory, floorplanRead, operationsView,
    });
    for (const [name, where] of filters) {
      if (!names.includes(name)) continue;
      const { rows } = await client.query(
        `SELECT * FROM ${relation(name)} WHERE ${where} ORDER BY _sequence`, [inboxUserId],
      );
      data[name] = rows.map(row => decodeRow(name, row));
    }
    return data;
  }
  if (floorplanRead && names.includes("floor_plans")) {
    const related = await loadRows(client, {
      auditLimit, retainReadingPhotoHistory,
      collections: names.filter(name => name !== "floor_plans"),
    });
    const { id, propertyId, full } = floorplanRead;
    // Keep embedded raster plans in PostgreSQL until a user opens a specific drawing.
    const projection = full ? "*" : "id, property_id, name, building_id, floor_id, version, updated_at, is_default, markers, geometry, COALESCE(image <> '', false) AS has_image";
    const result = await client.query(
      `SELECT ${projection} FROM warehouse.floor_plans WHERE ${id ? "id" : "property_id"} = $1 ORDER BY _sequence`,
      [id ?? propertyId],
    );
    related.floor_plans = result.rows.map(row => {
      const plan = decodeRow("floor_plans", row);
      if (!full) plan.hasImage = row.has_image;
      return plan;
    });
    return related;
  }
  // One round trip; REPEATABLE READ or the write lock gives one consistent view.
  const result = await client.query(
    names
      .map((name) => {
        // The operations screen needs the delivery state of each meter, including
        // its source-specific catalogue id. Other 1C payloads can be large.
        if (operationsView && name === "exchange_outbox")
          return `SELECT id, source_id, kind, status,
                    jsonb_build_object('catalog', jsonb_build_object('externalId', payload #> '{catalog,externalId}')) AS payload
                  FROM ${relation(name)} WHERE kind = 'meter_registrations' ORDER BY _sequence`;
        return name === "audit_log" && auditLimit !== null
          ? retainReadingPhotoHistory
            ? `SELECT * FROM (SELECT * FROM (SELECT * FROM ${relation(name)} ORDER BY _sequence DESC LIMIT ${Number(auditLimit)}) recent UNION SELECT * FROM ${relation(name)} WHERE action='reading_photo_corrected' AND entity_type='reading_submissions') retained ORDER BY _sequence`
            : `SELECT * FROM (SELECT * FROM ${relation(name)} ORDER BY _sequence DESC LIMIT ${Number(auditLimit)}) recent ORDER BY _sequence`
          : `SELECT * FROM ${relation(name)} ORDER BY _sequence`;
      })
      .join(";"),
  );
  const results = names.length === 1 ? [result] : result;
  return Object.fromEntries(
    names.map((name, index) => [
      name,
      results[index].rows.map((row) => decodeRow(name, row)),
    ]),
  );
}
export function normalizedData(data) {
  const normalized = emptyData();
  for (const [name, table] of Object.entries(tables)) {
    if (data[name] !== undefined && !Array.isArray(data[name]))
      throw new Error(`Invalid collection: ${name}`);
    normalized[name] = (data[name] ?? []).map((row) => {
      const values = encodeRow(name, row);
      return Object.fromEntries(
        table.columns.map((column, index) => [
          column.name,
          column.type === "jsonb" && values[index] !== null
            ? JSON.parse(values[index])
            : values[index],
        ]),
      );
    });
  }
  const unknown = Object.keys(data).filter((name) => !tables[name]);
  if (unknown.length)
    throw new Error(`Unknown collections: ${unknown.join(", ")}`);
  return normalized;
}
const deliveryHistory = new Set(["notification_deliveries", "notification_attempts"]);
export async function flushRows(client, before, after, { onTableChange, appendDeliveriesOnly = false } = {}) {
  assertBusinessReferences(after);
  if (appendDeliveriesOnly && (before.notification_deliveries.length || before.notification_attempts.length ||
      after.notification_attempts.length)) throw new Error("Cannot change delivery history in an append-only command");
  return flushCollections(client, before, after, Object.keys(tables), onTableChange, appendDeliveriesOnly);
}

// Only the outbound worker owns this narrow write path. Business transactions
// still require the complete model and all cross-collection integrity checks.
export async function flushDeliveryJournal(client, before, after) {
  const names = ["notification_deliveries", "notification_attempts", "audit_log"];
  for (const name of names) {
    if (after[name].length < before[name].length ||
        before[name].some((row, i) => row.id !== after[name][i].id))
      throw new Error("Cannot remove notification history");
  }
  if (before.notification_deliveries.length !== after.notification_deliveries.length ||
      after.notification_deliveries.some(row => !["email", "push"].includes(row.channel)))
    throw new Error("Only existing outbound deliveries can be updated");
  return flushCollections(client, before, after, names);
}

async function flushCollections(client, before, after, names, onTableChange, appendDeliveriesOnly = false) {
  let written = 0;
  for (const name of names) {
    const table = tables[name];
    const writtenBefore = written;
    const oldRows = new Map(
      before[name].map((row) => [rowKey(table, row), row]),
    );
    const nextRows = new Map(
      after[name].map((row) => [rowKey(table, row), row]),
    );
    if (nextRows.size !== after[name].length)
      throw new Error(`Duplicate identity in ${name}`);
    const keyColumns = table.key.map((key) =>
      table.columns.find((c) => c.name === key),
    );
    for (const [key, row] of oldRows)
      if (!nextRows.has(key)) {
        await client.query(
          `DELETE FROM ${relation(name)} WHERE ${keyColumns.map((c, i) => `${quote(c.sql)} = $${i + 1}`).join(" AND ")}`,
          table.key.map((k) => row[k]),
        );
        written++;
      }
    const changed = after[name].filter(
      (row) => !isDeepStrictEqual(row, oldRows.get(rowKey(table, row))),
    );
    for (let offset = 0; offset < changed.length; offset += 200) {
      const chunk = changed.slice(offset, offset + 200);
      const params = chunk.flatMap((row) => encodeRow(name, row));
      const values = chunk
        .map(
          (_, index) =>
            `(${table.columns.map((__, c) => `$${index * table.columns.length + c + 1}`).join(",")})`,
        )
        .join(",");
      const update = table.columns
        .filter((c) => !table.key.includes(c.name))
        .map((c) => `${quote(c.sql)} = EXCLUDED.${quote(c.sql)}`)
        .join(",");
      // Immutable history uses INSERT privileges only. A duplicate identity is
      // a conflict and rolls back the transaction instead of rewriting history.
      const appendOnly = (appendDeliveriesOnly && deliveryHistory.has(name)) ||
        ["audit_log", "service_acts", "handover_events", "handover_documents"].includes(name);
      const conflict = appendOnly ? "" : ` ON CONFLICT (${keyColumns.map((c) => quote(c.sql)).join(",")}) DO UPDATE SET ${update}`;
      await client.query(
        `INSERT INTO ${relation(name)} (${table.columns.map((c) => quote(c.sql)).join(",")}) VALUES ${values}${conflict}`,
        params,
      );
      written += chunk.length;
    }
    if (written !== writtenBefore) onTableChange?.(name);
  }
  return written;
}
