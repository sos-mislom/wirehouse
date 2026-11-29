import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { compileFunction } from "node:vm";
import { Duplex, Readable } from "node:stream";

const require = createRequire(import.meta.url);
const reviewed = Object.freeze({
  exceljs: "4.4.0",
  unzipper: "0.12.5",
  readerSha256:
    "f7625f314ff39396989c91880b8565d22b448e7760fc9e5f61bc661b5c234077",
  parserSha256:
    "e216439288d7133d9081956ec5f4556e4d12753c45c2910a98a3b4ed635950ab",
});
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function assertReviewedXlsxVendor({
  excelVersion,
  unzipVersion,
  readerSource,
  parserSource,
}) {
  if (
    excelVersion !== reviewed.exceljs ||
    unzipVersion !== reviewed.unzipper ||
    sha256(readerSource) !== reviewed.readerSha256 ||
    sha256(parserSource) !== reviewed.parserSha256
  )
    throw new Error(
      "The XLSX streaming adapter requires vendor compatibility review",
    );
}

const exceljs = require("exceljs"),
  unzipper = require("unzipper"),
  readerPath = require.resolve("exceljs/lib/stream/xlsx/workbook-reader.js"),
  readerRequire = createRequire(readerPath),
  readerSource = readFileSync(readerPath),
  parserSource = readFileSync(require.resolve("unzipper/lib/parse.js"));
assertReviewedXlsxVendor({
  excelVersion: require("exceljs/package.json").version,
  unzipVersion: require("unzipper/package.json").version,
  readerSource,
  parserSource,
});
if (
  typeof unzipper.Parse !== "function" ||
  typeof exceljs.Workbook !== "function" ||
  typeof exceljs.stream?.xlsx?.WorkbookWriter !== "function"
)
  throw new Error("Unexpected XLSX vendor API shape");

// ExcelJS 4.4.0's data/end iterator stops on unzipper's writable finish even
// while entries remain in its readable buffer. Give ONLY this isolated reader
// a normal readable end: Node's async iterator drains those entries first.
// No global require.cache, package export or dependency file is modified.
export function workbookZipParser(options) {
  const parser = unzipper.Parse(options);
  if (!options?.forceStream) return parser;
  return Duplex.from({
    writable: parser,
    readable: Readable.from(parser, { objectMode: true }),
  });
}
const readerZip = { ...unzipper, Parse: workbookZipParser };
const isolatedModule = { exports: {} };
// Execute the exact installed, hash-checked MIT vendor module with a scoped
// dependency. This is a CJS loader, not execution of a request/template/file.
// Vendor LICENSE: exceljs/LICENSE, Copyright (c) 2014–2019 Guyon Roche.
compileFunction(
  readerSource.toString("utf8"),
  ["require", "module", "exports", "__filename", "__dirname"],
  { filename: readerPath },
)(
  (name) => (name === "unzipper" ? readerZip : readerRequire(name)),
  isolatedModule,
  isolatedModule.exports,
  readerPath,
  dirname(readerPath),
);
const WorkbookReader = isolatedModule.exports;
if (
  typeof WorkbookReader !== "function" ||
  typeof WorkbookReader.prototype?.parse !== "function" ||
  typeof WorkbookReader.prototype?.[Symbol.asyncIterator] !== "function"
)
  throw new Error("Unexpected XLSX WorkbookReader API shape");

// Existing Workbook/JSZip and streaming Writer are the original vendor APIs.
// The upstream singleton and its public streaming Reader remain untouched.
export default {
  ...exceljs,
  stream: {
    ...exceljs.stream,
    xlsx: { ...exceljs.stream.xlsx, WorkbookReader },
  },
};
export const xlsxCompatibilityInfo = reviewed;
