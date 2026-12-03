import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

const sourceRoots = ["apps/api/src", "apps/web/src", "apps/mobile/scripts", "integrations/one-c/src", "packages/contracts/src"];
const sourceFile = /\.(?:[cm]?js|tsx?|jsx|bsl|xml|json|java|swift|py|plist|html)$/i;
const highConfidence = [
  /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]{32,}?-----END (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/,
  /\b(?:ghp_|github_pat_)[a-zA-Z0-9_]{36,}\b/,
  /\b(?:xoxb|xoxp)-\d{7,}-\d{7,}-[A-Za-z0-9-]{12,}\b/,
  /\b\d{7,12}:[\w-]{35}\b/,
];
async function* sourceFiles(root) {
  for (const entry of await fs.readdir(root, {withFileTypes:true})) {
    const file = path.join(root,entry.name);
    if (entry.isDirectory()) yield* sourceFiles(file);
    else if (entry.isFile() && sourceFile.test(entry.name)) yield file;
  }
}

test("runtime and mobile sources carry no embedded private keys or recognizable server tokens", async () => {
  const violations = [];
  for (const root of sourceRoots) {
    for await (const file of sourceFiles(root)) {
      const source = await fs.readFile(file,"utf8");
      if (highConfidence.some(pattern => pattern.test(source))) violations.push(file);
    }
  }
  assert.deepEqual(violations,[],"Detected embedded credentials in source files (values suppressed)");
});
