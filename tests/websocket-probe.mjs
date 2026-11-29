import WebSocket from "ws";

// Test transport only: report the actual handshake status and fail promptly on
// every other outcome. Never convert an error or timeout into an expected 403.
function phase(ws, name, timeoutMs, subscribe) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const listeners = [];
    const on = (event, listener) => {
      listeners.push([event, listener]);
      ws.on(event, listener);
    };
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const [event, listener] of listeners) ws.off(event, listener);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(
      () => finish(Error("WebSocket " + name + " timed out")),
      timeoutMs,
    );
    on("error", (error) =>
      finish(Error("WebSocket " + name + " failed: " + (error.code ?? error.name))),
    );
    if (name !== "close")
      on("close", (code) =>
        finish(Error("WebSocket " + name + " closed prematurely: " + code)),
      );
    try {
      subscribe(on, (result) => finish(null, result));
    } catch (error) {
      finish(error);
    }
  });
}

export async function probeWebSocket(
  url,
  { origin, authenticate, expectReady = true, timeoutMs = 10_000 } = {},
) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000)
    throw Error("A bounded WebSocket probe timeout is required");
  const ws = new WebSocket(url, { origin, handshakeTimeout: timeoutMs });
  // A late error following terminate() must not become an unhandled event.
  // During each awaited phase, its own error listener still rejects the probe.
  ws.on("error", () => {});
  try {
    const handshake = await phase(ws, "handshake", timeoutMs, (on, done) => {
      let headers;
      on("upgrade", (response) => {
        headers = response.headers;
      });
      on("open", () => done({ status: 101, headers }));
      on("unexpected-response", (_request, response) => {
        response.resume();
        done({ status: response.statusCode, headers: response.headers });
        ws.terminate();
      });
    });
    if (handshake.status !== 101) return handshake;
    let message;
    if (expectReady) {
      const incoming = await phase(ws, "ready frame", timeoutMs, (on, done) => {
        on("message", (data) => done(data));
        ws.send(JSON.stringify(authenticate));
      });
      message = JSON.parse(String(incoming));
    }
    // Install the close listener before initiating closure, including on
    // unexpected successful upgrades in a negative-handshake test.
    const closed = phase(ws, "close", timeoutMs, (on, done) =>
      on("close", (code) => done(code)),
    );
    ws.close(1000);
    const closeCode = await closed;
    return { ...handshake, message, closeCode };
  } finally {
    if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
  }
}
