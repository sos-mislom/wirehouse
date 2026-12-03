import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { postgresFixture } from "./helpers.mjs";
import { emptyData } from "../../apps/api/src/persistence/schema.js";
import { flushRows } from "../../apps/api/src/persistence/rows.js";

test("the dedicated API role can append an audit event with the ORM and cannot rewrite the journal or migration metadata", async t => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip("TEST_POSTGRES_URL is required");
  const pg = await postgresFixture();
  const role = "wirehouse_ci_runtime_" + crypto.randomBytes(8).toString("hex");
  const client = await pg.pool.connect();
  try {
    await client.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
    const sql = await readFile(new URL("../../infra/deploy/runtime-grants.sql", import.meta.url), "utf8");
    const grants = sql.replace(/^\\set ON_ERROR_STOP on\r?$/m, "").replaceAll(":'runtime_role'", `'${role}'`).replaceAll(':"runtime_role"', `"${role}"`);
    await client.query(grants);
    await client.query(grants); // Reapplying grants after migrations is safe.
    await client.query(`SET ROLE "${role}"`);
    const before = emptyData(), after = structuredClone(before);
    after.audit_log.push({ id: "rights-event", actorName: "Система", entityType: "meters", entityId: "meter", action: "updated", changes: {}, createdAt: new Date().toISOString() });
    await flushRows(client, before, after);
    assert.equal((await client.query("SELECT action FROM warehouse.audit_log WHERE id='rights-event'")).rows[0].action, "updated");
    const rights = await client.query(`SELECT
      has_schema_privilege('warehouse','CREATE') AS ddl,
      has_table_privilege('warehouse.audit_log','UPDATE') AS edit_history,
      has_table_privilege('warehouse.audit_log','DELETE') AS delete_history,
      has_table_privilege('warehouse.audit_log','TRUNCATE') AS truncate_history,
      has_table_privilege('warehouse.schema_migrations','INSERT') AS migrations,
      has_table_privilege('warehouse.storage_control','UPDATE') AS storage_metadata,
      has_table_privilege('warehouse.tickets','INSERT') AS create_ticket`);
    assert.deepEqual(rights.rows[0], { ddl:false, edit_history:false, delete_history:false, truncate_history:false, migrations:false, storage_metadata:false, create_ticket:true });
  } finally {
    await client.query("ROLLBACK");
    await client.query("RESET ROLE");
    try {
      await client.query(`DROP OWNED BY "${role}"`);
      await client.query(`DROP ROLE "${role}"`);
    } finally {
      client.release();
      await pg.cleanup();
    }
  }
});
