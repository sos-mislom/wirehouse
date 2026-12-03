import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  assertMigrated,
  migrate,
  readMigrationSources,
} from "../apps/api/src/persistence/migrate.js";

test("Schema 034 upgrades populated business data and existing login sessions in place", async (t) => {
  const root = process.env.UPGRADE_BASELINE_ROOT;
  assert.ok(
    root,
    "Set UPGRADE_BASELINE_ROOT to the checkout of the deployed schema 034 release",
  );
  const fromBaseline = (name) =>
    import(pathToFileURL(path.resolve(root, name)).href);
  const { fixture } = await fromBaseline("tests/fixtures.mjs");
  const { postgresFixture } = await fromBaseline("tests/postgres/helpers.mjs");
  const f = fixture();
  t.after(f.cleanup);
  // The old release performs the original installation in its own disposable database.
  const pg = await postgresFixture(f.db.data);
  t.after(pg.cleanup);
  const ledger = async () =>
    (
      await pg.pool.query(
        "SELECT name, checksum, applied_at FROM warehouse.schema_migrations ORDER BY name",
      )
    ).rows;
  const sessions = async () =>
    (await pg.pool.query("SELECT id FROM warehouse.auth_sessions ORDER BY id"))
      .rows;
  const previous = await ledger();
  assert.equal(previous.length, 34);
  assert.equal(previous.at(-1).name, "034-integration-operations.sql");
  const business = await pg.readState();
  const logins = await sessions();
  assert.ok(logins.length > 0 && business.leases.length > 0);

  assert.equal((await migrate(pg.pool)).status, "migrated");
  await assertMigrated(pg.pool);
  const next = await ledger();
  assert.equal(next.length, (await readMigrationSources()).length);
  assert.deepEqual(next.slice(0, previous.length), previous);
  assert.deepEqual(await pg.readState(), business);
  assert.deepEqual(await sessions(), logins);
  assert.equal((await migrate(pg.pool)).status, "already-migrated");
  assert.deepEqual(await ledger(), next);
  t.diagnostic(
    `${previous.length} → ${next.length} migrations; ${logins.length} session IDs preserved`,
  );
});
