import test from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";

test("Paired restore drill validates archives, exact data, isolated Docker and owned cleanup guards", async () => {
  const {stdout, stderr} = await promisify(execFile)(
    process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
    ["tests/restore_drill_test.py"],
    {timeout: 30000, env: {...process.env, PYTHONDONTWRITEBYTECODE: "1"}},
  );
  assert.match(stderr + stdout, /Ran 12 tests/);
  assert.match(stderr + stdout, /\bOK\b/);
});
