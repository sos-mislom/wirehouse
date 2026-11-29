import test from "node:test";
import assert from "node:assert/strict";
import {
  pythonRequirements,
  checkPythonDependencies,
} from "../scripts/check-python-dependencies.mjs";
test("Python advisory scanning includes Windows pins on every CI host without installing or executing COM dependencies", async () => {
  const input = 'pywin32==312; platform_system == "Windows"\n';
  let sent;
  const report = await checkPythonDependencies(input, {
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.osv.dev/v1/querybatch");
      sent = JSON.parse(options.body);
      return { ok: true, json: async () => ({ results: [{}] }) };
    },
  });
  assert.equal(report.ok, true);
  assert.equal(report.allPlatformPinsChecked, true);
  assert.deepEqual(sent.queries, [
    { package: { name: "pywin32", ecosystem: "PyPI" }, version: "312" },
  ]);
  for (const text of [
    "pywin32>=312",
    "-e git+https://example.invalid/repo",
    "--index-url https://example.invalid",
    "",
  ])
    assert.throws(() => pythonRequirements(text));
  const bad = await checkPythonDependencies(input, {
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        results: [{ vulns: [{ id: "GHSA-fixture-only" }] }],
      }),
    }),
  });
  assert.equal(bad.ok, false);
  await assert.rejects(
    checkPythonDependencies(input, {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ results: [] }),
      }),
    }),
    /Invalid/,
  );
  await assert.rejects(
    checkPythonDependencies(input, {
      fetchImpl: async () => ({ ok: false, status: 503 }),
    }),
    /HTTP 503/,
  );
});
