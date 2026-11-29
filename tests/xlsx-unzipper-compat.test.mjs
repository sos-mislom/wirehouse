import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// This test process alone substitutes the already-installed, licensed parser.
// It never edits dependency files, installs packages or changes another process.
const require = createRequire(import.meta.url);
const candidatePackage = [
  "node_modules/app-builder-lib/node_modules/unzipper/package.json",
  "node_modules/unzipper/package.json",
]
  .map((name) => path.resolve(name))
  .find(
    (name) =>
      fs.existsSync(name) &&
      JSON.parse(fs.readFileSync(name)).version === "0.12.5",
  );
assert.ok(
  candidatePackage,
  "The reviewed unzipper 0.12.5 must already be installed",
);
const candidateMetadata = JSON.parse(fs.readFileSync(candidatePackage));
assert.equal(candidateMetadata.license, "MIT");
assert.equal(Object.hasOwn(candidateMetadata.dependencies, "binary"), false);
assert.equal(Object.hasOwn(candidateMetadata.dependencies, "buffers"), false);
const candidateId = require.resolve(path.dirname(candidatePackage));
const candidate = require(candidateId);
const priorId = require.resolve("unzipper", {
  paths: [path.dirname(require.resolve("exceljs/package.json"))],
});
const original = require.cache[priorId];
if (priorId !== candidateId) {
  const replacement = new Module(priorId);
  replacement.filename = priorId;
  replacement.loaded = true;
  replacement.exports = candidate;
  require.cache[priorId] = replacement;
}
const ExcelJS = require("exceljs");
const evidence = fs.mkdtempSync(path.resolve(".local/xlsx-parser-compat-"));
const passed = new Set();
test.after(() => {
  if (priorId !== candidateId) {
    if (original) require.cache[priorId] = original;
    else delete require.cache[priorId];
  }
});

async function workbookBytes() {
  const output = new PassThrough(),
    chunks = [];
  output.on("data", (chunk) => chunks.push(chunk));
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: output,
    useStyles: true,
    useSharedStrings: true,
  });
  const sheet = workbook.addWorksheet("Начисления");
  sheet.columns = [
    { header: "Арендатор", key: "tenant", width: 28 },
    { header: "Сумма", key: "amount", style: { numFmt: '#,##0.00 "₽"' } },
    { header: "Дата", key: "day", style: { numFmt: "dd.mm.yyyy" } },
  ];
  sheet
    .addRow({
      tenant: "ООО Северный свет",
      amount: 14250.75,
      day: new Date("2026-11-29T00:00:00Z"),
    })
    .commit();
  sheet
    .addRow({
      tenant: "ИП Анна Морозова",
      amount: 12345.67,
      day: new Date("2026-11-30T00:00:00Z"),
    })
    .commit();
  sheet.commit();
  const readings = workbook.addWorksheet("Показания");
  readings.addRow(["Прибор", "Предыдущее", "Новое"]).commit();
  readings.addRow(["Холодная вода, помещение 101", 110.005, 130.111]).commit();
  readings.commit();
  await workbook.commit();
  return Buffer.concat(chunks);
}
const bounded = async (promise) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("Parser did not settle")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
test("Licensed parser preserves actual ExcelJS streaming writer/reader with Cyrillic, money, dates and styles", async () => {
  const bytes = await workbookBytes();
  assert.ok(bytes.length > 1000);
  const filename = path.join(evidence, "rental-workbook.xlsx");
  fs.writeFileSync(filename, bytes);
  // Use the vendor's real file-stream entry point. ExcelJS 4.4.0 prematurely
  // ends Readable.from([wholeZipBuffer]) with both old and new parsers; that
  // existing sync-buffer limitation is not hidden by a relaxed assertion.
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(filename, {
    worksheets: "emit",
    sharedStrings: "cache",
    styles: "cache",
  });
  const sheets = [];
  await bounded(
    (async () => {
      for await (const worksheet of reader) {
        const rows = [];
        for await (const row of worksheet) rows.push(row.values.slice(1));
        sheets.push({ name: worksheet.name, rows });
      }
    })(),
  );
  assert.deepEqual(
    sheets.map((s) => s.name),
    ["Начисления", "Показания"],
  );
  assert.equal(sheets[0].rows[1][0], "ООО Северный свет");
  assert.equal(sheets[0].rows[1][1], 14250.75);
  assert.equal(sheets[0].rows[2][1], 12345.67);
  assert.equal(sheets[0].rows[1][2].toISOString(), "2026-11-29T00:00:00.000Z");
  assert.equal(sheets[1].rows[1][0], "Холодная вода, помещение 101");
  assert.equal(sheets[1].rows[1][2], 130.111);
  // The ordinary JSZip reader is checked too, but does not substitute for the
  // streaming-reader assertions above, which execute unzipper.Parse directly.
  const regular = new ExcelJS.Workbook();
  await regular.xlsx.load(bytes);
  assert.equal(
    regular.getWorksheet("Начисления").getCell("B2").numFmt,
    '#,##0.00 "₽"',
  );
  assert.equal(regular.getWorksheet("Показания").getCell("C2").value, 130.111);
  passed.add("streaming_workbook");
});
test("Parser forceStream entries drain correctly and expose the same Open/Parse APIs", async () => {
  const bytes = await workbookBytes(),
    names = [];
  const parser = Readable.from([bytes]).pipe(
    candidate.Parse({ forceStream: true }),
  );
  try {
    await bounded(
      (async () => {
        for await (const entry of parser) {
          names.push(entry.path);
          assert.ok(["File", "Directory"].includes(entry.type));
          if (entry.path === "xl/workbook.xml")
            assert.match((await entry.buffer()).toString("utf8"), /Начисления/);
          else await entry.autodrain().promise();
        }
      })(),
    );
  } finally {
    parser.destroy();
  }
  assert.ok(names.includes("xl/worksheets/sheet2.xml"));
  const directory = await candidate.Open.buffer(bytes);
  assert.equal(directory.files.length, names.length);
  passed.add("entry_drain");
});
test("Malformed and interrupted ZIP streams fail within a bound and do not hang or silently return a workbook", async () => {
  const bytes = await workbookBytes();
  for (const damaged of [
    Buffer.from("not a ZIP archive"),
    bytes.subarray(0, 20),
  ]) {
    const parser = Readable.from([damaged]).pipe(
      candidate.Parse({ forceStream: true }),
    );
    try {
      await assert.rejects(
        bounded(
          (async () => {
            for await (const entry of parser) await entry.autodrain().promise();
          })(),
        ),
        /invalid|FILE_ENDED|unexpected/i,
      );
    } finally {
      parser.destroy();
    }
  }
  const input = new PassThrough(),
    parser = candidate.Parse({ forceStream: true });
  const consumed = (async () => {
    for await (const entry of parser) await entry.autodrain().promise();
  })();
  const sent = pipeline(input, parser);
  const settled = Promise.allSettled([sent, consumed]);
  input.write(bytes.subarray(0, 32));
  input.destroy(Error("owned interrupted stream"));
  try {
    const results = await bounded(settled);
    assert.ok(results.every((result) => result.status === "rejected"));
  } finally {
    input.destroy();
    parser.destroy();
  }
  passed.add("malformed_interrupted");
  if (passed.size === 3) {
    fs.writeFileSync(
      path.join(evidence, "proof.json"),
      JSON.stringify(
        {
          exceljs: "4.4.0",
          unzipper: "0.12.5",
          license: "MIT",
          actualStreamingWriter: true,
          actualWorkbookReaderFile: true,
          cyrillicMoneyDatesStyles: true,
          entryDrain: true,
          malformedInterruptedRejected: true,
          cacheSubstitutionOnly: priorId !== candidateId,
          dependencyFilesUnchanged: true,
          knownExistingSyncBufferLimitation: true,
        },
        null,
        2,
      ),
    );
    console.log(
      "XLSX parser compatibility evidence:",
      path.relative(process.cwd(), evidence),
    );
  }
});
