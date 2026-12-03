import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { readMigrationSources } from "../apps/api/src/persistence/migrate.js";

test("The release contains every SQL migration registered in version order", async (t) => {
  const registered = await readMigrationSources();
  assert.ok(registered.length > 0);
  const temporary = await fs.mkdtemp(
    path.join(os.tmpdir(), "bytrix-migrations-"),
  );
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const directory = pathToFileURL(temporary + path.sep);
  await Promise.all(
    registered.map(({ name, sql }) =>
      fs.writeFile(new URL(name, directory), sql),
    ),
  );
  assert.deepEqual(await readMigrationSources(directory), registered);

  const unregistered = new URL("999-unregistered.sql", directory);
  await fs.writeFile(unregistered, "SELECT 1;");
  await assert.rejects(
    readMigrationSources(directory),
    /Unregistered migration files: 999-unregistered.sql/,
  );
  await fs.unlink(unregistered);
  await fs.unlink(new URL(registered[0].name, directory));
  await assert.rejects(
    readMigrationSources(directory),
    /Missing registered migration files: 001-relational.sql/,
  );
});
