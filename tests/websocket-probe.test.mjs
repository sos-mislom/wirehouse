import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { probeWebSocket } from "./websocket-probe.mjs";

async function fixture(t, upgrade) {
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) =>
    upgrade(request, socket, head, wss),
  );
  t.after(async () => {
    for (const client of wss.clients) client.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  return { origin, url: origin.replace("http:", "ws:") + "/owned-probe", wss };
}

for (const status of [403, 400])
  test("WebSocket probe reports actual HTTP " + status, async (t) => {
    const f = await fixture(t, (_request, socket) =>
      socket.end(
        "HTTP/1.1 " + status + " Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      ),
    );
    const result = await probeWebSocket(f.url, {
      origin: f.origin,
      expectReady: false,
      timeoutMs: 1000,
    });
    assert.equal(result.status, status);
  });

test("WebSocket probe rejects a destroyed handshake instead of waiting for an HTTP event", async (t) => {
  const f = await fixture(t, (_request, socket) => socket.destroy());
  await assert.rejects(
    probeWebSocket(f.url, { origin: f.origin, expectReady: false, timeoutMs: 1000 }),
    /WebSocket handshake failed/,
  );
});

test("WebSocket probe returns unexpected 101 to the negative test rather than hanging", async (t) => {
  const f = await fixture(t, (request, socket, head, wss) =>
    wss.handleUpgrade(request, socket, head, () => {}),
  );
  const result = await probeWebSocket(f.url, {
    origin: f.origin,
    expectReady: false,
    timeoutMs: 1000,
  });
  assert.equal(result.status, 101);
  assert.equal(result.closeCode, 1000);
});

test("WebSocket probe subscribes before authentication and receives the actual frame", async (t) => {
  const message = { type: "ready", protocol: 1, cursor: { revision: "1" }, resources: [] };
  const f = await fixture(t, (request, socket, head, wss) =>
    wss.handleUpgrade(request, socket, head, (client) =>
      client.on("message", (data) => {
        assert.deepEqual(JSON.parse(String(data)), { type: "authenticate", protocol: 1, token: "owned-fixture" });
        client.send(JSON.stringify(message));
      }),
    ),
  );
  const result = await probeWebSocket(f.url, {
    origin: f.origin,
    authenticate: { type: "authenticate", protocol: 1, token: "owned-fixture" },
    timeoutMs: 1000,
  });
  assert.equal(result.status, 101);
  assert.deepEqual(result.message, message);
  assert.equal(result.closeCode, 1000);
});

test("WebSocket probe bounds a missing first frame and terminates its socket", async (t) => {
  const f = await fixture(t, (request, socket, head, wss) =>
    wss.handleUpgrade(request, socket, head, () => {}),
  );
  await assert.rejects(
    probeWebSocket(f.url, {
      origin: f.origin,
      authenticate: { type: "authenticate", protocol: 1, token: "owned-fixture" },
      timeoutMs: 100,
    }),
    /WebSocket ready frame timed out/,
  );
});
