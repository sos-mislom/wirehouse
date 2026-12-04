import fs from "node:fs/promises";
import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { loadRows } from "./rows.js";
import { WRITE_LOCK } from "./pool.js";

const migrations = [
  "001-relational.sql",
  "002-remove-legacy-state.sql",
  "003-operations-platform.sql",
  "004-maintenance-import.sql",
  "005-business-workflows.sql",
  "006-context-assignments.sql",
  "007-existing-business-records.sql",
  "008-work-estimate-binding.sql",
  "009-exchange-page-indexes.sql",
  "010-realtime-state.sql",
  "011-catalog-import.sql",
  "012-accounting-contacts.sql",
  "013-accounting-status.sql",
  "014-executor-refusal.sql",
  "015-dispatch.sql",
  "016-default-building-plans.sql",
  "017-idempotency-keys.sql",
  "018-push-devices.sql",
  "019-maintenance-planning.sql",
  "020-notification-controls.sql",
  "021-accounting-link-authority.sql",
  "022-document-versions.sql",
  "023-ticket-comment-audience.sql",
  "024-auth-sessions.sql",
  "025-meter-specifications.sql",
  "026-push-auth-session.sql",
  "027-ticket-catalog.sql",
  "028-ticket-oversight.sql",
  '029-announcement-segments.sql',
  '030-equipment-hierarchy.sql',
  '031-operational-observability.sql',
  '032-background-jobs.sql',
  '033-indexed-search.sql',
  '034-integration-operations.sql',
  '035-service-analytics.sql',
  '036-handover.sql',
  '037-maintenance-service.sql',
  '038-handover-protocol.sql',
  '039-audit-snapshot-indexes.sql',
  '040-auth-session-device-details.sql',
];

export async function readMigrationSources(
  directory = new URL("./migrations/", import.meta.url),
) {
  const files = (await fs.readdir(directory))
    .filter((name) => /\.sql$/i.test(name))
    .sort();
  const unexpected = files.filter((name) => !migrations.includes(name));
  if (unexpected.length)
    throw new Error(`Unregistered migration files: ${unexpected.join(", ")}`);
  const missing = migrations.filter((name) => !files.includes(name));
  if (missing.length)
    throw new Error(`Missing registered migration files: ${missing.join(", ")}`);
  const versionsInOrder = migrations.every((name, index) =>
    name.startsWith(String(index + 1).padStart(3, "0") + "-"),
  );
  if (!versionsInOrder || !isDeepStrictEqual(files, migrations))
    throw new Error("Migration versions must be unique, consecutive and in order");
  return Promise.all(
    migrations.map(async (name) => {
      const sql = await fs.readFile(new URL(name, directory), "utf8");
      return {
        name,
        sql,
        checksum: crypto.createHash("sha256").update(sql).digest("hex"),
      };
    }),
  );
}

export async function assertMigrated(client) {
  const expected = await readMigrationSources();
  const { rows } = await client.query(
    "SELECT name, checksum FROM warehouse.schema_migrations ORDER BY name",
  );
  if (
    !isDeepStrictEqual(
      rows,
      expected.map(({ name, checksum }) => ({ name, checksum })),
    )
  )
    throw new Error(
      "Database schema differs from this release; run the matching migration",
    );
  const control = await client.query(
    "SELECT id FROM warehouse.storage_control WHERE id",
  );
  if (!control.rows[0]) throw new Error("Database storage is not initialized");
}

async function withMigrationLock(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SET LOCAL lock_timeout = '15s'; SET LOCAL statement_timeout = '5min'",
    );
    await client.query("SELECT pg_advisory_xact_lock($1,$2)", WRITE_LOCK);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function flushMigrationConstraints(client) {
  // Later DDL can touch tables populated by an earlier migration. Validate its
  // deferred FK/constraint-trigger work first, while keeping the whole upgrade
  // atomic. Restore declared initial timing for the next migration, rather than
  // making initially-immediate constraints deferred as a side effect.
  const { rows } = await client.query(
    `SELECT DISTINCT n.nspname AS schema, c.conname AS name
       FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
      WHERE c.condeferrable AND c.condeferred
      ORDER BY n.nspname, c.conname`,
  );
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  if (rows.length) {
    const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
    await client.query(
      `SET CONSTRAINTS ${rows.map((row) => `${quote(row.schema)}.${quote(row.name)}`).join(",")} DEFERRED`,
    );
  }
}

async function executeMigration(client, migration) {
  if (migration.name !== "022-document-versions.sql") {
    await client.query(migration.sql);
    return;
  }
  // This already-published script backfills document families between two ALTERs.
  // On populated databases its new deferred FKs queue events even for unchanged
  // nullable references. Keep the recorded SQL/checksum intact and validate the
  // backfill before the second ALTER, still inside the same upgrade transaction.
  const checkpoint = "UPDATE warehouse.entity_documents SET family_id=id;";
  const parts = migration.sql.split(checkpoint);
  if (
    migration.checksum !==
      "816141bbcccc76df5ff443ec073071a761c9642bcb304ad43b95e538d8ddd092" ||
    parts.length !== 2
  )
    throw new Error("Unrecognized document-version migration checkpoint");
  await client.query(parts[0] + checkpoint);
  await flushMigrationConstraints(client);
  await client.query(parts[1]);
}

export async function migrate(pool) {
  return withMigrationLock(pool, async (client) => {
    await client.query(
      "CREATE SCHEMA IF NOT EXISTS warehouse; CREATE TABLE IF NOT EXISTS warehouse.schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const applied = (
      await client.query(
        "SELECT name, checksum FROM warehouse.schema_migrations ORDER BY name",
      )
    ).rows;
    const expected = await readMigrationSources();
    let schemaChanged = false;
    for (const row of applied)
      if (
        !expected.some(
          (migration) =>
            migration.name === row.name && migration.checksum === row.checksum,
        )
      )
        throw new Error(`Unrecognized or modified migration: ${row.name}`);

    for (const migration of expected)
      if (!applied.some((row) => row.name === migration.name)) {
        // A fresh transaction has no pending migration writes before its first
        // script; do not override the timing of constraints it will create.
        if (schemaChanged) await flushMigrationConstraints(client);
        await executeMigration(client, migration);
        await client.query(
          "INSERT INTO warehouse.schema_migrations (name,checksum) VALUES ($1,$2)",
          [migration.name, migration.checksum],
        );
        schemaChanged = true;
      }

    const control = (
      await client.query(
        "SELECT migration_counts FROM warehouse.storage_control WHERE id",
      )
    ).rows[0];
    if (control)
      return {
        status: schemaChanged ? "migrated" : "already-migrated",
        counts: control.migration_counts,
      };

    const restored = await loadRows(client);
    const counts = Object.fromEntries(
      Object.entries(restored).map(([name, rows]) => [name, rows.length]),
    );
    await client.query(
      "INSERT INTO warehouse.storage_control (id,migration_counts) VALUES (true,$1)",
      [counts],
    );
    return {
      status: "initialized",
      counts,
      sha256: crypto
        .createHash("sha256")
        .update(JSON.stringify(restored))
        .digest("hex"),
    };
  });
}
