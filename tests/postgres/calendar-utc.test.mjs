import test from "node:test";
import assert from "node:assert/strict";
import { createPool } from "../../apps/api/src/persistence/pool.js";

test("the API returns UTC instants and unshifted calendar days from PostgreSQL", async t => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip("TEST_POSTGRES_URL required");
  const pool = createPool(process.env.TEST_POSTGRES_URL);
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    for (const zone of ["UTC", "Asia/Yekaterinburg", "America/Los_Angeles"]) {
      await client.query("SELECT set_config('TimeZone', $1, true)", [zone]);
      const {rows: [row]} = await client.query(
        "SELECT $1::date AS day, $2::timestamptz AS moment",
        ["2026-03-01", "2026-03-01 02:30:00+05"],
      );
      assert.deepEqual(row, { day: "2026-03-01", moment: "2026-02-28T21:30:00.000Z" });
    }
  } finally {
    try { await client.query("ROLLBACK"); } finally { client.release(); await pool.end(); }
  }
});
