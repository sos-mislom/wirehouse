import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

// One type scale for the web app: 12 captions, 14 body, 16 small headings and
// phone inputs, 20 section titles, 28 page titles; 40 only on the login screen.
const allowed = new Set(["12px", "14px", "16px", "20px", "28px", "40px", "inherit", "1em", "100%", "11pt"]);
const root = path.resolve("apps/web/src");
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? files(path.join(dir, entry.name)) : entry.name.endsWith(".css") ? [path.join(dir, entry.name)] : []);

test("web CSS uses only the type scale", () => {
  const off = [];
  for (const file of files(root)) {
    const css = fs.readFileSync(file, "utf8");
    for (const match of css.matchAll(/font-size:\s*([^;}]+)/g)) {
      const value = match[1].trim();
      if (!allowed.has(value) && !value.startsWith("var(")) off.push(`${path.relative(root, file)}: ${value}`);
    }
  }
  assert.deepEqual(off, []);
});
