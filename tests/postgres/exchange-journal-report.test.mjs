import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { fixture } from "../fixtures.mjs";
import { createFixtureAccessToken } from "../session-fixtures.mjs";
import { journalFixtureRows } from "../exchange-journal-fixture.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";

test(
  "SQL exchange journal workbook uses exact source/role, status, direction and search; pending age and processing interval remain separate",
  { timeout: 180000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    f.admin.full_name = f.manager.full_name = "Сергей Котов";
    for (const id of ["source-a", "source-b"])
      f.db.data.accounting_sources.push({
        id,
        name: "Аренда",
        environment: "test",
        active: true,
        createdBy: f.admin.id,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    const rows = journalFixtureRows();
    for (const row of rows) {
      const { direction, sourceName, ...stored } = row;
      f.db.data["exchange_" + direction].push({
        ...stored,
        payloadHash: "hash",
        payload: { secret: "private-fixture-payload" },
        correlationId: null,
      });
    }
    const { base, secret } = await startBusinessHttp(t, f);
    const get = (query, actor = f.admin) =>
      fetch(
        base + "/api/accounting/exchange.xlsx?" + new URLSearchParams(query),
        {
          headers: actor
            ? {
                Authorization:
                  "Bearer " +
                  createFixtureAccessToken(
                    { sub: actor.id, role: actor.role },
                    secret,
                  ),
              }
            : {},
        },
      );
    assert.equal((await get({}, null)).status, 401);
    assert.equal((await get({}, f.manager)).status, 403);
    assert.equal((await get({ limit: "10" })).status, 400);
    async function workbook(query) {
      const response = await get(query);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /spreadsheetml/);
      assert.match(response.headers.get("cache-control"), /no-store/);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(Buffer.from(await response.arrayBuffer()));
      return book.worksheets[0];
    }
    const errors = await workbook({
      sourceId: "source-a",
      direction: "outbox",
      status: "failed",
      q: "Осмотр-",
    });
    const exported = errors.getSheetValues().slice(2);
    assert.equal(exported.length, 31);
    assert.deepEqual(
      new Set(exported.map((r) => r[1])),
      new Set(rows.slice(0, 31).map((r) => r.messageId)),
    );
    assert.ok(
      exported.every(
        (r) =>
          r[4] === "source-a" && r[5] === "Ошибка" && r[10] === 77 && !r[11],
      ),
    );
    const other = await workbook({
      sourceId: "source-b",
      direction: "outbox",
      status: "failed",
    });
    assert.equal(other.rowCount, 2);
    assert.equal(other.getCell("A2").value, "Осмотр-другая-база");
    const waiting = await workbook({ sourceId: "source-a", status: "pending" });
    const row = waiting.getRow(2).values;
    assert.equal(row[5], "В очереди");
    assert.equal(row[10], "");
    assert.equal(
      row[11],
      Math.floor((row[12].getTime() - row[8].getTime()) / 1000),
    );
    const unsafe = await workbook({ q: "Без категории" });
    assert.equal(
      unsafe.getCell("F2").value,
      "Источник не подтвердил обработку",
    );
    assert.doesNotMatch(
      JSON.stringify(unsafe.getSheetValues()),
      /private-fixture|Bearer|payloadHash|correlationId/,
    );
    const empty = await workbook({ sourceId: "source-b", direction: "inbox" });
    assert.equal(empty.rowCount, 1);
  },
);
