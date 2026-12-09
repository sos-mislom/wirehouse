import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
const output = path.resolve(process.argv[2] || ".deploy/release.tar.gz");
const staging = fs.mkdtempSync(path.join(os.tmpdir(), "wirehouse-release-"));
const releasePaths = [
    "package.json",
    "package-lock.json",
    ".dockerignore",
    "apps/api/package.json",
    "apps/web/package.json",
    "scripts/create-initial-admin.mjs",
    "README.md",
    "scripts/build-one-c.py",
    "scripts/configure-one-c.py",
    "scripts/inspect-one-c.py",
    "scripts/inspect-one-c-data.py",
    "scripts/one-c-demo.py",
    "apps/api/src/",
    "apps/api/assets/",
    "packages/contracts/",
    "infra/deploy/",
    "docs/",
    "integrations/one-c/",
  ];
try {
  if (
    execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], {
      encoding: "utf8",
    }).trim()
  )
    throw new Error(
      "Commit release changes before packaging so REVISION identifies the deployed sources",
    );
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  // Database migration checksums depend on the exact bytes stored in Git.
  const sources = path.join(staging, "sources.tar");
  execFileSync("git", ["-c", "core.autocrlf=false", "archive", "--format=tar", "-o", sources, revision, "--", ...releasePaths]);
  execFileSync("tar", ["-xf", sources, "-C", staging]);
  fs.unlinkSync(sources);
  if (!fs.existsSync("apps/web/dist/index.html"))
    throw new Error("Run npm run build:web before packaging");
  fs.writeFileSync(
    path.join(staging, "REVISION"),
    `${revision}\n`,
  );
  fs.cpSync("apps/web/dist", path.join(staging, "apps/web/dist"), {
    recursive: true,
  });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  execFileSync("tar", ["-czf", output, "-C", staging, "."]);
  console.log(
    `Release archive: ${output}; sources from ${revision} plus web build`,
  );
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
