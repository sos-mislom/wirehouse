import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRentalDataset } from "./catalog.mjs";
import { canonicalJson, contentHash } from "./identity.mjs";
import { createDatasetManifest, planReconciliation } from "./manifest.mjs";
import { validateRentalDataset } from "./validate.mjs";
import { createScenarios } from "./scenarios.mjs";
import { createNativeSeedPlan } from "./native-plan.mjs";
import { verifyAssets } from "./assets.mjs";

/** Offline export only: deliberately has no --apply/HTTP/COM/database capability. */
export async function exportPackage({
  output,
  asOf = "2026-11-29",
  repositoryRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  ),
}) {
  if (!output) throw Error("Explicit --output directory required");
  const dataset = createRentalDataset({ asOf }),
    manifest = createDatasetManifest(dataset);
  const files = {
    "dataset.json": dataset,
    "manifest.json": manifest,
    "validation.json": validateRentalDataset(dataset),
    "scenarios.json": createScenarios(dataset),
    "native-plan.json": createNativeSeedPlan(dataset),
    "assets.json": await verifyAssets(dataset, repositoryRoot),
    "reconciliation.json": planReconciliation(manifest),
  };
  const packageManifest = {
    schemaVersion: 1,
    namespace: dataset.namespace,
    files: Object.entries(files).map(([name, data]) => ({
      name,
      sha256: contentHash(data),
    })),
    runtimePassClaimed: false,
    nativePassClaimed: false,
  };
  files["package.json"] = packageManifest;
  const target = path.resolve(output);
  await mkdir(target, { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    const body = canonicalJson(data) + "\n",
      destination = path.join(target, name);
    try {
      const existing = await readFile(destination, "utf8");
      if (existing !== body)
        throw Error(
          `Immutable package differs: ${name}; choose a new directory`,
        );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await writeFile(destination, body, { encoding: "utf8", flag: "wx" });
    }
  }
  return {
    output: target,
    datasetSha256: manifest.datasetSha256,
    packageSha256: contentHash(packageManifest),
    counts: manifest.counts,
    totalRecords: files["validation.json"].totalRecords,
    executionAllowed: false,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2),
    options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!["--output", "--as-of"].includes(args[i]) || !args[i + 1])
      throw Error(
        "Usage: node scripts/rental-demo/export.mjs --output <new-directory> [--as-of YYYY-MM-DD]",
      );
    options[args[i] === "--output" ? "output" : "asOf"] = args[i + 1];
  }
  console.log(JSON.stringify(await exportPackage(options), null, 2));
}
