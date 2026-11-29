import test from "node:test";
import assert from "node:assert/strict";
import { createServerConnection } from "../apps/web/src/platform/server-connection.ts";
const token = (sub, sid) =>
  "x." + Buffer.from(JSON.stringify({ sub, sid })).toString("base64url") + ".x";
test("Connection states require authenticated server evidence and fence old sessions and sockets", () => {
  let now = 20000;
  const s = createServerConnection(() => now),
    a = token("a", "one"),
    b = token("b", "two"),
    old = s.bind(a);
  assert.equal(s.get(), "connecting");
  s.http(a, true);
  assert.equal(s.get(), "online");
  old.closed();
  assert.equal(s.get(), "online");
  now += 16000;
  old.closed();
  assert.equal(s.get(), "connecting");
  s.http(a, false);
  assert.equal(s.get(), "offline");
  old.connecting();
  assert.equal(s.get(), "offline");
  old.ready();
  assert.equal(s.get(), "online");
  const next = s.bind(b);
  assert.equal(s.get(), "connecting");
  old.ready();
  s.http(a, true);
  assert.equal(s.get(), "connecting");
  s.http(b, false);
  assert.equal(s.get(), "offline");
  next.stop();
  next.ready();
  assert.equal(s.get(), "offline");
  assert.equal(s.identity(), "b:two");
});
