import { decodeRow } from "./schema.js";
import { literalSearch, searchable } from "./search.js";

// An explicit metadata projection avoids reading/decompressing JSONB payloads.
const reportColumns =
  "id,source_id,message_id,kind,status,attempts,error,created_at,updated_at,next_attempt_at,_sequence";
const fromMessages = (columns) => `(
  SELECT 'inbox'::text AS direction,${columns} FROM warehouse.exchange_inbox
  UNION ALL
  SELECT 'outbox'::text AS direction,${columns} FROM warehouse.exchange_outbox
) messages JOIN warehouse.accounting_sources sources ON sources.id=messages.source_id`;
const messages = fromMessages(reportColumns + ",correlation_id,result");
const ordering =
  "messages.created_at DESC NULLS LAST,messages.direction,messages._sequence DESC";
const where = `($1='' OR messages.direction=$1)
  AND ($2='' OR messages.status=$2)
  AND ($3='' OR messages.source_id=$3)
  AND ($4='' OR ${searchable("concat_ws(' ',messages.message_id,messages.kind,messages.error,sources.name)")} LIKE '%' || $4 || '%')`;

export async function exchangePage(
  client,
  { direction, status, sourceId, q, offset, limit },
) {
  const params = [direction, status, sourceId, literalSearch(q)];
  const count = await client.query(
    `SELECT count(*)::int AS total FROM ${messages} WHERE ${where}`,
    params,
  );
  const rows = await client.query(
    `SELECT messages.*, sources.name AS source_name FROM ${messages} WHERE ${where}
     ORDER BY ${ordering} LIMIT $5 OFFSET $6`,
    [...params, limit, offset],
  );
  return {
    items: rows.rows.map((row) => {
      const { payload, payloadHash, ...item } = decodeRow(
        `exchange_${row.direction}`,
        row,
      );
      return { ...item, direction: row.direction, sourceName: row.source_name };
    }),
    total: count.rows[0].total,
    offset,
    limit,
  };
}

// Bound one filtered snapshot. One extra row detects overflow without counting
// or serializing large JSONB payloads/results from the exchange tables.
export async function exchangeExportRows(
  client,
  { direction, status, sourceId, q },
  limit,
) {
  const result = await client.query(
    `SELECT messages.*,sources.name AS source_name FROM ${fromMessages(reportColumns)} WHERE ${where}
     ORDER BY ${ordering} LIMIT $5`,
    [direction, status, sourceId, literalSearch(q), limit + 1],
  );
  return result.rows.map((row) => ({
    direction: row.direction,
    sourceId: row.source_id,
    sourceName: row.source_name,
    messageId: row.message_id,
    kind: row.kind,
    status: row.status,
    attempts: row.attempts,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}
