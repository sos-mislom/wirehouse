import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
export function dependencyInventory(lockText) {
  const lock = JSON.parse(lockText);
  if (lock.lockfileVersion !== 3 || !lock.packages)
    throw Error("npm lockfile v3 is required");
  const workspaces = Object.entries(lock.packages).filter(
    ([name, row]) => !name.includes("node_modules") && !row.link,
  );
  const declarations = [];
  for (const [workspace, row] of workspaces)
    for (const section of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
    ])
      for (const [name, range] of Object.entries(row[section] ?? {}))
        declarations.push({
          workspace: workspace || ".",
          name,
          range,
          kind: section,
        });
  declarations.sort((a, b) =>
    (a.workspace + "/" + a.name + "/" + a.kind).localeCompare(
      b.workspace + "/" + b.name + "/" + b.kind,
      "en",
    ),
  );
  const packages = Object.entries(lock.packages)
    .filter(
      ([location, row]) => location.includes("node_modules/") && !row.link,
    )
    .map(([location, row]) => {
      const name = row.name ?? location.slice(location.lastIndexOf("node_modules/") + 13);
      if (!row.version) throw Error("Dependency version missing: " + location);
      return {
        location,
        name,
        version: row.version,
        license: typeof row.license === "string" ? row.license : "UNKNOWN",
        developmentOnly: row.dev === true,
        optional: row.optional === true,
      };
    })
    .sort((a, b) => a.location.localeCompare(b.location, "en"));
  const licenseCounts = {};
  for (const row of packages)
    licenseCounts[row.license] = (licenseCounts[row.license] ?? 0) + 1;
  return {
    schemaVersion: 1,
    source: "package-lock.json",
    // Git checks out the same lockfile with CRLF on Windows and LF in Linux CI.
    // Normalize only line endings; dependency/content changes still change it.
    lockSha256: crypto
      .createHash("sha256")
      .update(lockText.replace(/\r\n/g, "\n"))
      .digest("hex"),
    scope:
      "All third-party npm package installations in the lockfile, including development and optional packages. Native Maven/CocoaPods/OS components and cloud service terms are documented separately in VENDOR_SDK_SERVICES_RU.md.",
    declarations,
    packageCount: packages.length,
    licenseCounts: Object.fromEntries(Object.entries(licenseCounts).sort()),
    packages,
  };
}
export function generate(root, { check = false } = {}) {
  const target = path.join(root, "docs/DEPENDENCY_INVENTORY.json");
  const bytes =
    JSON.stringify(
      dependencyInventory(
        fs.readFileSync(path.join(root, "package-lock.json"), "utf8"),
      ),
      null,
      2,
    ) + "\n";
  if (check) {
    if (!fs.existsSync(target) || fs.readFileSync(target, "utf8") !== bytes)
      throw Error(
        "Dependency inventory is stale: run node scripts/dependency-inventory.mjs",
      );
  } else fs.writeFileSync(target, bytes);
  return JSON.parse(bytes);
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  const result = generate(root, { check: process.argv.includes("--check") });
  console.log(
    `Dependency inventory: ${result.packageCount} package installations; ${result.licenseCounts.UNKNOWN ?? 0} licenses require review`,
  );
}
