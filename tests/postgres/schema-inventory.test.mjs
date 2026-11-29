import test from "node:test";
import assert from "node:assert/strict";
import { relationalInventory } from "../../scripts/generate-openapi.mjs";
import { postgresFixture } from "./helpers.mjs";

test(
  "Generated ERD inventory matches a freshly migrated PostgreSQL schema including private repositories and composite FKs",
  { timeout: 180000 },
  async (t) => {
    const pg = await postgresFixture(undefined, {
      authenticatedSessions: false,
    });
    t.after(pg.cleanup);
    const inventory = relationalInventory(),
      sorted = (values) =>
        [...values].sort((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b), "en"),
        );
    const actualTables = await pg.pool.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='warehouse' ORDER BY tablename",
    );
    assert.deepEqual(
      actualTables.rows.map((r) => r.tablename),
      inventory.tables.map((r) => r.name),
    );
    const columns = await pg.pool.query(
      "SELECT table_name,column_name,data_type,is_nullable FROM information_schema.columns WHERE table_schema='warehouse' ORDER BY table_name,column_name",
    );
    const normalizedType = (type) =>
      ({
        "timestamp with time zone": "timestamptz",
        "timestamp without time zone": "timestamp",
      })[type] ?? type;
    const expectedColumns = inventory.tables.flatMap((table) =>
      table.columns.map((column) => ({
        table_name: table.name,
        column_name: column.name,
        data_type: column.type.replace(/\(.*\)/, ""),
        is_nullable: column.required ? "NO" : "YES",
      })),
    );
    const actualColumns = columns.rows.map((row) => ({
      ...row,
      data_type: normalizedType(row.data_type),
    }));
    const columnDifferences = [
      ...actualColumns
        .filter(
          (actual) =>
            !expectedColumns.some(
              (expected) => JSON.stringify(actual) === JSON.stringify(expected),
            ),
        )
        .map((actual) => ({ unexpectedActual: actual })),
      ...expectedColumns
        .filter(
          (expected) =>
            !actualColumns.some(
              (actual) => JSON.stringify(actual) === JSON.stringify(expected),
            ),
        )
        .map((expected) => ({ missingExpected: expected })),
    ];
    assert.deepEqual(
      columnDifferences,
      [],
      "Every generated column/type/nullability must match PostgreSQL",
    );
    const primaryKeys = await pg.pool.query(`
    SELECT rel.relname AS table_name, array_agg(att.attname::text ORDER BY ord.n) AS columns
      FROM pg_constraint c
      JOIN pg_class rel ON rel.oid=c.conrelid
      JOIN pg_namespace ns ON ns.oid=rel.relnamespace
      CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS ord(attnum,n)
      JOIN pg_attribute att ON att.attrelid=rel.oid AND att.attnum=ord.attnum
     WHERE ns.nspname='warehouse' AND c.contype='p'
     GROUP BY c.oid,rel.relname`);
    assert.deepEqual(
      sorted(primaryKeys.rows),
      sorted(
        inventory.tables
          .filter((t) => t.key.length)
          .map((t) => ({ table_name: t.name, columns: t.key })),
      ),
    );
    const foreignKeys = await pg.pool.query(`
    SELECT src.relname AS "from", dst.relname AS "to",
           array_agg(a.attname::text ORDER BY ord.n) AS columns,
           array_agg(b.attname::text ORDER BY ord.n) AS "targetColumns"
      FROM pg_constraint c
      JOIN pg_class src ON src.oid=c.conrelid
      JOIN pg_class dst ON dst.oid=c.confrelid
      JOIN pg_namespace ns ON ns.oid=src.relnamespace
      CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY AS ord(srcnum,dstnum,n)
      JOIN pg_attribute a ON a.attrelid=src.oid AND a.attnum=ord.srcnum
      JOIN pg_attribute b ON b.attrelid=dst.oid AND b.attnum=ord.dstnum
     WHERE ns.nspname='warehouse' AND c.contype='f'
     GROUP BY c.oid,src.relname,dst.relname`);
    const signature = (fk) => ({
      from: fk.from,
      to: fk.to,
      columns: fk.columns,
      targetColumns: fk.targetColumns,
    });
    assert.deepEqual(
      sorted(foreignKeys.rows.map(signature)),
      sorted(inventory.foreignKeys.map(signature)),
    );
  },
);
