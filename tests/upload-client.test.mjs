import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
test("Progress uploads preserve command body/key/trace through the existing single 401 refresh retry", async (t) => {
  const dir = fs.mkdtempSync(path.resolve(".local/upload-client-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stub = path.join(dir, "session.mjs");
  fs.writeFileSync(
    stub,
    'export const resolveAccessToken=async(token,force)=>force?"renewed-fixture-token":token;export const getAccessToken=()=>null;export const accessIdentity=()=>null;export const onSessionChange=()=>()=>{};',
  );
  const entry = path.join(dir, "entry.mjs");
  fs.writeFileSync(
    entry,
    `export {apiRequest}from${JSON.stringify(path.resolve("apps/web/src/api/client.ts").replaceAll("\\", "/"))};`,
  );
  await build({
    configFile: false,
    logLevel: "silent",
    define: {
      "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(
        "http://fixture.invalid",
      ),
      "import.meta.env.VITE_WAREHOUSE_MOBILE_ROLES": JSON.stringify(""),
    },
    plugins: [
      {
        name: "owned-auth-interface-fixture",
        enforce: "pre",
        resolveId(source) {
          if (source === "./session" || source.endsWith("/api/session"))
            return stub;
        },
      },
    ],
    build: {
      outDir: path.join(dir, "dist"),
      lib: { entry, formats: ["es"], fileName: () => "client.mjs" },
      minify: false,
    },
  });
  const original = globalThis.XMLHttpRequest,
    requests = [],
    events = [];
  class XHR {
    upload = {};
    headers = {};
    statusText = "fixture";
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(k, v) {
      this.headers[k] = v;
    }
    getAllResponseHeaders() {
      return "Content-Type: application/json\r\n";
    }
    send(body) {
      requests.push({ body, headers: this.headers });
      queueMicrotask(() => {
        this.upload.onprogress({ loaded: 4, total: 8, lengthComputable: true });
        this.status = requests.length === 1 ? 401 : 200;
        this.responseText = JSON.stringify(
          this.status === 401
            ? { error: "expired" }
            : { item: { id: "accepted" } },
        );
        this.onload();
      });
    }
    abort() {
      this.onabort?.();
    }
  }
  globalThis.XMLHttpRequest = XHR;
  t.after(() => {
    globalThis.XMLHttpRequest = original;
  });
  const { apiRequest } = await import(
    pathToFileURL(path.join(dir, "dist/client.mjs"))
  );
  const result = await apiRequest("/api/documents", {
    token: "expired-fixture-token",
    method: "POST",
    body: { name: "photo.jpg", contentBase64: "AAEC" },
    onUploadProgress: (e) => events.push(e),
  });
  assert.equal(result.item.id, "accepted");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].body, requests[1].body);
  assert.equal(
    requests[0].headers["idempotency-key"],
    requests[1].headers["idempotency-key"],
  );
  assert.equal(
    requests[0].headers["x-trace-id"],
    requests[1].headers["x-trace-id"],
  );
  assert.equal(
    requests[0].headers.authorization,
    "Bearer expired-fixture-token",
  );
  assert.equal(
    requests[1].headers.authorization,
    "Bearer renewed-fixture-token",
  );
  assert.equal(events.length, 2);
});
