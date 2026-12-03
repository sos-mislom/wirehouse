import assert from "node:assert/strict";
import test from "node:test";
import { migrate } from "../../apps/api/src/persistence/migrate.js";
import { loadRows } from "../../apps/api/src/persistence/rows.js";
import { postgresFixture } from "./helpers.mjs";

async function readSnapshot(pool, retainReadingPhotoHistory) {
  let plan;
  const client = {
    async query(sql) {
      const result = await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);
      plan = result.rows[0]["QUERY PLAN"][0].Plan;
      return pool.query(sql);
    },
  };
  const { audit_log } = await loadRows(client, {
    collections: ["audit_log"],
    auditLimit: 200,
    retainReadingPhotoHistory,
  });
  return { ids: audit_log.map(row => row.id), plan };
}

function indexNames(node) {
  return [node["Index Name"], ...(node.Plans ?? []).flatMap(indexNames)].filter(Boolean);
}

function buffers(plan) {
  return plan["Shared Hit Blocks"] + plan["Shared Read Blocks"];
}

test("Audit snapshots use bounded recency and photo-correction scans as history grows", async t => {
  const pg = await postgresFixture();
  t.after(pg.cleanup);
  // Recreate the previous release in this suite's private database.
  await pg.pool.query(`
    DROP INDEX warehouse.audit_log_reading_photo_idx, warehouse.audit_log_sequence_idx;
    DELETE FROM warehouse.schema_migrations WHERE name='039-audit-snapshot-indexes.sql';
    INSERT INTO warehouse.audit_log (id, actor_name, action, entity_type, entity_id, changes, created_at)
    SELECT 'entry-' || n, 'operator-' || (n % 100),
           CASE WHEN n % 1000 = 0 THEN 'reading_photo_corrected' ELSE 'updated' END,
           CASE WHEN n % 5 = 0 THEN 'reading_submissions' ELSE 'tickets' END,
           (n % 7500)::text, jsonb_build_object('after', jsonb_build_object('value', n)),
           timestamptz '2026-01-01 00:00:00+00' + n * interval '1 minute'
    FROM generate_series(1,60000) entries(n);
    ANALYZE warehouse.audit_log;
  `);

  const beforeTail = await readSnapshot(pg.pool, false);
  const beforePhotos = await readSnapshot(pg.pool, true);
  assert.equal((await migrate(pg.pool)).status, "migrated");
  const tail = await readSnapshot(pg.pool, false);
  const photos = await readSnapshot(pg.pool, true);
  assert.deepEqual(tail.ids, beforeTail.ids);
  assert.deepEqual(photos.ids, beforePhotos.ids);
  assert.equal(tail.ids.length, 200);
  assert.equal(photos.ids.length, 259);
  assert.equal(tail.ids.at(0), "entry-59801");
  assert.equal(photos.ids.at(0), "entry-1000");
  assert.ok(indexNames(tail.plan).includes("audit_log_sequence_idx"));
  assert.ok(indexNames(photos.plan).includes("audit_log_reading_photo_idx"));
  for (const [name, before, after] of [
    ["recent", beforeTail, tail],
    ["recent with corrections", beforePhotos, photos],
  ]) {
    t.diagnostic(`${name}: shared blocks ${buffers(before.plan)} -> ${buffers(after.plan)}; indexes: ${indexNames(after.plan).join(", ")}`);
    assert.ok(buffers(after.plan) < buffers(before.plan));
  }
});
