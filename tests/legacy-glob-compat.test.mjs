import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);

test("desktop packaging expands files and cleans native wildcard paths", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bytrix-asar-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "documents");
  await mkdir(source);
  await writeFile(path.join(source, "invoice.txt"), "invoice");
  const asar = require("@electron/asar");
  const archive = path.join(root, "app.asar");
  await asar.createPackage(source, archive);
  assert.equal(asar.extractFile(archive, "invoice.txt").toString(), "invoice");

  const tempRequire = createRequire(require.resolve("temp"));
  await promisify(tempRequire("rimraf"))(path.join(source, "*.txt"));
  assert.deepEqual(await readdir(source), []);
});
