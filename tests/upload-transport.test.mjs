import test from "node:test";
import assert from "node:assert/strict";
import { uploadJson } from "../apps/web/src/api/upload-transport.ts";
test("Upload transport reports only genuine computable events, waits for acceptance and keeps response metadata", async (t) => {
  let xhr;
  class XHR {
    upload = {};
    headers = {};
    status = 200;
    statusText = "OK";
    responseText = '{"item":{"id":"one"}}';
    open(...args) {
      this.opened = args;
    }
    setRequestHeader(k, v) {
      this.headers[k] = v;
    }
    getAllResponseHeaders() {
      return "Content-Type: application/json\r\nX-Request-ID: 00000000-0000-4000-8000-000000000001\r\n";
    }
    send(body) {
      this.body = body;
      xhr = this;
    }
    abort() {
      this.onabort?.();
    }
  }
  const original = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = XHR;
  t.after(() => {
    globalThis.XMLHttpRequest = original;
  });
  const events = [];
  let accepted = false;
  const pending = uploadJson(
    "/api/documents",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer fixture-only",
        "Idempotency-Key": "same-command",
      },
      body: "123456",
    },
    (e) => events.push(e),
  ).then((r) => {
    accepted = true;
    return r;
  });
  xhr.upload.onprogress({ lengthComputable: false, loaded: 2, total: 0 });
  assert.deepEqual(events, []);
  xhr.upload.onprogress({ lengthComputable: true, loaded: 3, total: 6 });
  xhr.upload.onprogress({ lengthComputable: true, loaded: 6, total: 6 });
  await Promise.resolve();
  assert.equal(accepted, false);
  assert.deepEqual(events, [
    { loaded: 3, total: 6 },
    { loaded: 6, total: 6 },
  ]);
  xhr.onload();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("X-Request-ID"),
    "00000000-0000-4000-8000-000000000001",
  );
  assert.equal((await response.json()).item.id, "one");
  assert.equal(xhr.headers["idempotency-key"], "same-command");
  assert.equal(xhr.withCredentials, false);
  const controller = new AbortController(),
    cancelled = uploadJson(
      "/api/documents",
      { body: "x", signal: controller.signal },
      () => {},
    );
  controller.abort();
  await assert.rejects(cancelled, (e) => e.name === "AbortError");
  const failed = uploadJson("/api/documents", { body: "x" }, () => {});
  xhr.onerror();
  await assert.rejects(failed, TypeError);
});
