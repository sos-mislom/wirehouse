import test from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {postgresFixture} from "./helpers.mjs";

test("Isolated restore validation checks every pending legacy FK/CHECK, quotes identifiers and rejects bad rows without rewriting data", {timeout: 180000}, async t => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip("TEST_POSTGRES_URL is required");
  const {stdout: sql} = await promisify(execFile)(
    process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
    ["infra/deploy/restore-drill.py", "--constraint-validation-sql"],
    {timeout: 30000, env: {...process.env, PYTHONDONTWRITEBYTECODE: "1"}},
  );
  const pg = await postgresFixture(undefined, {applyMigration: false, authenticatedSessions: false});
  t.after(pg.cleanup);
  await pg.pool.query(`CREATE SCHEMA warehouse; CREATE SCHEMA untouched;
    CREATE TABLE warehouse.parent(id integer PRIMARY KEY);
    INSERT INTO warehouse.parent VALUES (1);
    CREATE TABLE warehouse."restored "" sample"(id integer, parent_id integer, amount integer);
    INSERT INTO warehouse."restored "" sample" VALUES (1,99,7);
    ALTER TABLE warehouse."restored "" sample" ADD CONSTRAINT "legacy "" nonnegative" CHECK(amount>=0) NOT VALID;
    ALTER TABLE warehouse."restored "" sample" ADD CONSTRAINT "legacy "" foreign key" FOREIGN KEY(parent_id) REFERENCES warehouse.parent(id) NOT VALID;
    CREATE TABLE untouched.legacy(value integer);
    INSERT INTO untouched.legacy VALUES (-1);
    ALTER TABLE untouched.legacy ADD CONSTRAINT legacy_invalid CHECK(value>=0) NOT VALID;`);
  const state = async () => (await pg.pool.query("SELECT convalidated FROM pg_catalog.pg_constraint WHERE connamespace='warehouse'::regnamespace AND contype IN ('f','c') ORDER BY conname")).rows.map(r => r.convalidated);
  const values = async () => (await pg.pool.query('SELECT * FROM warehouse."restored "" sample" ORDER BY id')).rows;
  const beforeForeignFailure = await values();
  await assert.rejects(pg.pool.query(sql), error => error.code === "23503");
  assert.deepEqual(await state(), [false, false]);
  assert.deepEqual(await values(), beforeForeignFailure);
  await pg.pool.query('UPDATE warehouse."restored "" sample" SET parent_id=1, amount=0');
  // CHECK NOT VALID still protects new writes. Use the existing bad legacy row
  // before introducing its constraint to test historical validation explicitly.
  await pg.pool.query(`ALTER TABLE warehouse."restored "" sample" DROP CONSTRAINT "legacy "" nonnegative";
    UPDATE warehouse."restored "" sample" SET amount=-1;
    ALTER TABLE warehouse."restored "" sample" ADD CONSTRAINT "legacy "" nonnegative" CHECK(amount>=0) NOT VALID;`);
  const beforeCheckFailure = await values();
  await assert.rejects(pg.pool.query(sql), error => error.code === "23514");
  assert.deepEqual(await state(), [false, false]);
  assert.deepEqual(await values(), beforeCheckFailure);
  await pg.pool.query('UPDATE warehouse."restored "" sample" SET amount=7');
  const beforeSuccess = await values();
  await pg.pool.query(sql);
  assert.deepEqual(await state(), [true, true]);
  assert.deepEqual(await values(), beforeSuccess);
  assert.equal((await pg.pool.query("SELECT convalidated FROM pg_catalog.pg_constraint WHERE connamespace='untouched'::regnamespace AND contype='c'")).rows[0].convalidated, false);
});
