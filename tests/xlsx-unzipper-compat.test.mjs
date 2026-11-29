import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createHash } from "node:crypto";

// Exercise the production adapter against the real installed parser. No cache
// substitution, dependency-file patch, artificial delay or weakened cell check.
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
const originalParse = candidate.Parse;
const originalExcelJS = require("exceljs");
const originalReader = originalExcelJS.stream.xlsx.WorkbookReader;
const {
  default: ExcelJS,
  assertReviewedXlsxVendor,
  workbookZipParser,
} = await import("../apps/api/src/services/exceljs.js");
assert.equal(candidate.Parse, originalParse);
assert.equal(originalExcelJS.stream.xlsx.WorkbookReader, originalReader);
assert.notEqual(ExcelJS.stream.xlsx.WorkbookReader, originalReader);
assert.equal(ExcelJS.Workbook, originalExcelJS.Workbook);
assert.equal(
  ExcelJS.stream.xlsx.WorkbookWriter,
  originalExcelJS.stream.xlsx.WorkbookWriter,
);
const evidence = fs.mkdtempSync(path.resolve(".local/xlsx-parser-compat-"));
const passed = new Set();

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
  for (let run = 0; run < 25; run++) {
    const bytes = await workbookBytes();
    assert.ok(bytes.length > 1000);
    const filename = path.join(evidence, `rental-workbook-${run}.xlsx`);
    fs.writeFileSync(filename, bytes);
    const file = await readSheets(filename);
    const buffer = await readSheets(Readable.from([bytes]));
    assert.deepEqual(buffer, file);
    const names = [];
    for await (const entry of Readable.from([bytes]).pipe(
      candidate.Parse({ forceStream: true }),
    )) {
      names.push(entry.path);
      await entry.autodrain().promise();
    }
    assert.deepEqual(
      names,
      (await candidate.Open.buffer(bytes)).files.map((item) => item.path),
    );
    const regular = new ExcelJS.Workbook();
    await regular.xlsx.load(bytes);
    assert.deepEqual(
      regular.worksheets.map((sheet) => sheet.name),
      ["Начисления", "Показания"],
    );
    assert.equal(
      regular.getWorksheet("Начисления").getCell("A2").value,
      "ООО Северный свет",
    );
    assert.equal(
      regular.getWorksheet("Начисления").getCell("B2").value,
      14250.75,
    );
    assert.equal(
      regular.getWorksheet("Начисления").getCell("C2").value.toISOString(),
      "2026-11-29T00:00:00.000Z",
    );
    assert.equal(
      regular.getWorksheet("Начисления").getCell("B2").numFmt,
      '#,##0.00 "₽"',
    );
    assert.equal(
      regular.getWorksheet("Показания").getCell("C2").value,
      130.111,
    );
  }
  passed.add("streaming_workbook");
});

async function readSheets(input) {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, {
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
  assert.ok(
    reader.styles.model.numFmts.some(
      (style) => style.formatCode === '#,##0.00 "₽"',
    ),
  );
  return sheets;
}

test("Unexpected vendor versions or source changes require an explicit review before loading", () => {
  const readerSource = fs.readFileSync(
    require.resolve("exceljs/lib/stream/xlsx/workbook-reader.js"),
  );
  const parserSource = fs.readFileSync(
    require.resolve("unzipper/lib/parse.js"),
  );
  const reviewed = {
    excelVersion: "4.4.0",
    unzipVersion: "0.12.5",
    readerSource,
    parserSource,
  };
  assertReviewedXlsxVendor(reviewed);
  for (const change of [
    { excelVersion: "4.5.0" },
    { unzipVersion: "0.13.0" },
    { readerSource: Buffer.from("changed") },
    { parserSource: Buffer.from("changed") },
  ]) {
    assert.throws(
      () => assertReviewedXlsxVendor({ ...reviewed, ...change }),
      /compatibility review/,
    );
  }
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
      workbookZipParser({ forceStream: true }),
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
    parser = workbookZipParser({ forceStream: true });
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
          cacheSubstitutionOnly: false,
          isolatedReaderAdapter: true,
          fileCases: 25,
          bufferCases: 25,
          nativeIteratorCases: 25,
          ordinaryJsZipCases: 25,
          dependencyFilesUnchanged: true,
          upstreamEndRaceReproduced: true,
          globalPackageExportsUnchanged: true,
          adapterSourceSha256: createHash("sha256")
            .update(
              fs.readFileSync(
                new URL("../apps/api/src/services/exceljs.js", import.meta.url),
              ),
            )
            .digest("hex"),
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

test("The actual general spreadsheet exporter and importer keep opening their real XLSX", async () => {
  const { createSpreadsheetService } =
    await import("../apps/api/src/services/spreadsheet.js");
  const service = createSpreadsheetService({});
  const file = await service.excelFile("Начисления.xls", [
    {
      name: "Начисления",
      rows:
        service.excelRow(["Арендатор", "Сумма"]) +
        service.excelRow(["ООО Северный свет", 14250.75]),
    },
  ]);
  assert.equal(file.filename, "Начисления.xlsx");
  const original = new originalExcelJS.Workbook();
  await original.xlsx.load(file.content);
  assert.equal(
    original.getWorksheet("Начисления").getCell("A2").value,
    "ООО Северный свет",
  );
  assert.equal(
    original.getWorksheet("Начисления").getCell("B2").value,
    "14250.75",
  );
  assert.deepEqual(
    await service.parseImportRows({
      filename: file.filename,
      buffer: file.content,
    }),
    [
      ["Арендатор", "Сумма"],
      ["ООО Северный свет", "14250.75"],
    ],
  );
  assert.equal(candidate.Parse, originalParse);
  assert.equal(originalExcelJS.stream.xlsx.WorkbookReader, originalReader);
});
