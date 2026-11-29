import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export function pythonRequirements(text) {
  const rows = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(
      /^([A-Za-z0-9_.-]+)==([A-Za-z0-9][A-Za-z0-9_.+!-]*)(?:\s*;\s*([^#]+))?$/,
    );
    if (!match)
      throw Error(
        "Python dependency must be an exact reviewed package/version pin",
      );
    rows.push({
      name: match[1].replace(/[-_.]+/g, "-").toLowerCase(),
      version: match[2],
      marker: match[3]?.trim() ?? null,
    });
  }
  if (!rows.length) throw Error("Python dependency inventory is empty");
  return rows;
}
export async function checkPythonDependencies(
  text,
  { fetchImpl = fetch } = {},
) {
  const packages = pythonRequirements(text);
  // Do not evaluate platform markers here: Windows-only COM dependencies must
  // still be checked when the security job itself runs on Linux.
  const response = await fetchImpl("https://api.osv.dev/v1/querybatch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      queries: packages.map(({ name, version }) => ({
        package: { name, ecosystem: "PyPI" },
        version,
      })),
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok)
    throw Error("Python advisory service failed: HTTP " + response.status);
  const data = await response.json();
  if (!Array.isArray(data.results) || data.results.length !== packages.length)
    throw Error("Invalid Python advisory response");
  const results = data.results.map((row, index) => {
    if (
      !row ||
      typeof row !== "object" ||
      (row.vulns !== undefined && !Array.isArray(row.vulns))
    )
      throw Error("Invalid Python advisory result");
    const advisories = (row.vulns ?? []).map((v) => {
      if (typeof v?.id !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(v.id))
        throw Error("Invalid Python advisory identity");
      return v.id;
    });
    return { ...packages[index], advisories };
  });
  return {
    provider: "OSV",
    allPlatformPinsChecked: true,
    ok: results.every((r) => !r.advisories.length),
    results,
  };
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  try {
    const report = await checkPythonDependencies(
      fs.readFileSync(
        path.join(root, "integrations/one-c/requirements.txt"),
        "utf8",
      ),
    );
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
