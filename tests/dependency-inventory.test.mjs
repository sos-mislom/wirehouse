import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import {
  dependencyInventory,
  generate,
} from "../scripts/dependency-inventory.mjs";
test("License inventory is deterministic, includes nested/development SDKs and keeps unknown licenses explicit", () => {
  const data = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { "@scope/sdk": "1.0.0" } },
      "apps/api": { devDependencies: { tool: "2.0.0" } },
      "node_modules/@scope/sdk": { version: "1.0.0", license: "Apache-2.0" },
      "node_modules/a/node_modules/local-alias": { name: "tool", version: "2.0.0", dev: true },
      "node_modules/@warehouse/api": { link: true, resolved: "apps/api" },
    },
  });
  const result = dependencyInventory(data);
  assert.deepEqual(result, dependencyInventory(data));
  assert.equal(result.packageCount, 2);
  assert.equal(result.packages[0].name, "@scope/sdk");
  assert.equal(result.packages[1].name, "tool");
  assert.equal(result.packages[1].license, "UNKNOWN");
  assert.equal(result.packages[1].developmentOnly, true);
  assert.equal(result.declarations.length, 2);
  assert.match(result.lockSha256, /^[0-9a-f]{64}$/);
});
test("Lockfile provenance is identical for LF/CRLF checkout and still detects changed dependencies", () => {
  const lf = JSON.stringify({
    lockfileVersion: 3,
    packages: { "node_modules/tool": { version: "1.0.0", license: "MIT" } },
  }, null, 2) + "\n";
  const crlf = lf.replace(/\n/g, "\r\n");
  const inventory = dependencyInventory(lf);
  assert.deepEqual(dependencyInventory(crlf), inventory);
  assert.equal(inventory.lockSha256,
    crypto.createHash("sha256").update(lf).digest("hex"));
  assert.notEqual(dependencyInventory(crlf.replace("1.0.0", "1.0.1")).lockSha256,
    inventory.lockSha256);
});
test("Committed inventory exactly matches the current lockfile; CI scans all dependencies and schedules reviewable updates", () => {
  const result = generate(process.cwd(), { check: true });
  assert.equal(
    result.packageCount,
    Object.entries(
      JSON.parse(fs.readFileSync("package-lock.json", "utf8")).packages,
    ).filter(([p, r]) => p.includes("node_modules/") && !r.link).length,
  );
  const workflow = fs.readFileSync(
    ".github/workflows/dependency-security.yml",
    "utf8",
  );
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /npm audit --json --audit-level=high/);
  assert.doesNotMatch(workflow, /continue-on-error|audit fix/);
  assert.match(workflow, /^\s*run: npm audit --json --audit-level=high --registry=https:\/\/registry\.npmjs\.org > dependency-audit\.json\s*$/m);
  assert.match(workflow, /^\s*run: npm audit --omit=dev --workspace apps\/api --include-workspace-root --json --audit-level=high --registry=https:\/\/registry\.npmjs\.org > runtime-api-dependency-audit\.json\s*$/m);
  const updates = fs.readFileSync(".github/dependabot.yml", "utf8");
  assert.match(updates, /package-ecosystem: npm/);
  assert.match(updates, /package-ecosystem: github-actions/);
  assert.match(updates, /package-ecosystem: pip/);
  assert.equal((updates.match(/interval: weekly/g) ?? []).length, 3);
});
