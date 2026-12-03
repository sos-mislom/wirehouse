import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(process.argv[2] || "bytrix-technical-docs.zip");
const files = [
  "docs/ARCHITECTURE.md",
  "docs/DEPLOYMENT.md",
  "docs/DATABASE.md",
  "docs/DATABASE_ERD.md",
  "docs/API_VERSIONING_AND_TRACING_RU.md",
  "docs/MOBILE_UPLOAD_QUEUE_RU.md",
  "docs/REALTIME.md",
  "docs/api/README.md",
  "docs/api/ROUTES.md",
  "docs/api/openapi.json",
  "docs/api/database-schema.json",
  "docs/api/requests.http",
  "apps/api/src/persistence/migrations",
  "tests/accounting-source-authority.test.mjs",
  "tests/openapi.test.mjs",
  "tests/openapi-http.test.mjs",
  "tests/postgres/http-version-trace.test.mjs",
];

// Ship exactly the reviewed revision, including Git's commit ID in the ZIP comment.
execFileSync(
  "git",
  ["archive", "--format=zip", "-o", output, "HEAD", "--", ...files],
  { cwd: root },
);
console.log(output);
