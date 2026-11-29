import { WebSocketServer, WebSocket } from "ws";
import { readAccessClaims,requiresMfa } from "../services/auth-sessions.js";
import { realtimeResources } from "../../../../packages/contracts/src/realtime.ts";
import { realtimeClientMessageSchema } from "../../../../packages/contracts/src/realtime-schema.ts";
import { allowedResources } from "./topics.js";
import { listenForChanges } from "./pg-listener.js";
import { canonicalizeApiUrl, traceForRequest, validTraceId } from "../http/request-trace.js";

const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
const mobileOrigins = new Set([
  "capacitor://localhost",
  "http://localhost",
  "https://localhost",
]);
export function allowedOrigin(request) {
  try {
    const origin = new URL(request.headers.origin);
    const host = new URL(`http://${request.headers.host}`);
    if (
      mobileOrigins.has(request.headers.origin) &&
      (request.socket.encrypted ||
        request.headers["x-forwarded-proto"] === "https")
    )
      return true;
    if (!["http:", "https:"].includes(origin.protocol)) return false;
    const forwarded = request.headers["x-forwarded-proto"];
    const protocol =
      request.socket.encrypted || forwarded === "https" ? "https:" : "http:";
    return (
      (origin.host === host.host && origin.protocol === protocol) ||
      (loopback.has(origin.hostname) &&
        loopback.has(host.hostname) &&
        origin.protocol === "http:")
    );
  } catch {
    return false;
  }
}

export function attachRealtime(
  server,
  {
    db,
    databaseUrl,
    jwtSecret,
    heartbeatMs = 25000,
    batchMs = 200,
    authTimeoutMs = 5000,
    traceLogger = value => console.info(JSON.stringify(value)),
  },
) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 4096,
    perMessageDeflate: false,
  });
  const peers = new Map();
  let batch,
    flushing = false,
    closed = false,
    cursor;
  const pending = new Set();
  const identity = async (token) => {
    let claims;
    try {
      claims = readAccessClaims(token, jwtSecret);
    } catch {
      return null;
    }
    if (
      !claims?.sub ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= Date.now() / 1000
    )
      return null;
    const found = await db.authFindSession({userId:claims.sub,sessionId:claims.sid});
    return found&&(!requiresMfa(found.user)||found.session.mfa_verified_at)?found.user:null;
  };
  const send = (ws, message) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 256 * 1024) {
      ws.close(1013, "Slow connection");
      return;
    }
    ws.send(JSON.stringify(message));
  };
  const authorize = async (ws, peer, cache = new Map()) => {
    if (!cache.has(peer.token)) cache.set(peer.token, identity(peer.token));
    const user = await cache.get(peer.token);
    if (!user) {
      ws.close(4401, `Authentication required [${peer.trace.requestId}]`);
      return false;
    }
    peer.resources = allowedResources(user);
    if (!peer.resources.length) {
      ws.close(4403, `Workspace access denied [${peer.trace.requestId}]`);
      return false;
    }
    return true;
  };
  const flush = async () => {
    batch = null;
    if (flushing || closed) return;
    flushing = true;
    const resources = [...pending],
      currentCursor = cursor;
    pending.clear();
    const cache = new Map();
    try {
      await Promise.all(
        [...peers].map(async ([ws, peer]) => {
          if (!peer.ready) return;
          try {
            if (!(await authorize(ws, peer, cache))) return;
            const visible = resources.filter((r) => peer.resources.includes(r));
            // Even an empty batch advances the cursor without disclosing records.
            send(ws, {
              type: "invalidate",
              cursor: currentCursor,
              resources: visible,
            });
          } catch {
            ws.close(1013, "Storage unavailable");
          }
        }),
      );
    } finally {
      flushing = false;
      if (pending.size && !closed) batch = setTimeout(flush, batchMs);
    }
  };
  const enqueue = (event) => {
    if (
      !cursor ||
      cursor.epoch !== event.cursor.epoch ||
      BigInt(event.cursor.revision) >= BigInt(cursor.revision)
    )
      cursor = event.cursor;
    for (const resource of event.resources) pending.add(resource);
    if (!batch && !flushing && !closed) batch = setTimeout(flush, batchMs);
  };
  const stopListener = listenForChanges(databaseUrl, {
    onChange: enqueue,
    onReady: (cursor) => enqueue({ cursor, resources: realtimeResources }),
  });
  const upgrade = (request, socket, head) => {
    let url;
    try {
      url = new URL(request.url, "http://localhost");
      canonicalizeApiUrl(request, url);
    } catch {
      socket.destroy();
      return;
    }
    const query = [...url.searchParams], queryTrace = query.length === 1 && query[0][0] === "trace_id" ? query[0][1] : undefined;
    const validQuery = !query.length || (validTraceId(queryTrace) && (!request.headers["x-trace-id"] || request.headers["x-trace-id"] === queryTrace));
    const trace = traceForRequest(request, queryTrace);
    const ip = request.headers["x-real-ip"] ?? request.socket.remoteAddress;
    const count = [...peers.values()].filter((p) => p.ip === ip).length;
    if (
      closed ||
      url.pathname !== "/api/realtime" ||
      !validQuery ||
      !allowedOrigin(request) ||
      count >= 128 ||
      peers.size >= 2048
    ) {
      socket.end(`HTTP/1.1 403 Forbidden\r\nX-Request-ID: ${trace.requestId}\r\nX-Trace-ID: ${trace.traceId}\r\nConnection: close\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) =>
      wss.emit("connection", ws, ip, trace),
    );
  };
  server.on("upgrade", upgrade);
  wss.on("headers", (headers, request) => {
    const trace = traceForRequest(request);
    headers.push(`X-Request-ID: ${trace.requestId}`, `X-Trace-ID: ${trace.traceId}`);
  });
  wss.on("connection", (ws, ip, trace) => {
    const started = performance.now();
    const peer = {
      ip,
      trace,
      token: "",
      resources: [],
      ready: false,
      alive: true,
      processing: false,
      lastCheck: 0,
    };
    peers.set(ws, peer);
    const timeout = setTimeout(
      () =>
        ws.close(
          peer.token ? 1013 : 4401,
          peer.token
            ? `Authentication storage timeout [${trace.requestId}]`
            : `Authentication required [${trace.requestId}]`,
        ),
      authTimeoutMs,
    );
    ws.on("error", () => {});
    ws.on("pong", () => {
      peer.alive = true;
    });
    ws.on("close", (code) => {
      clearTimeout(timeout);
      peers.delete(ws);
      try { traceLogger({ event: "websocket_connection", requestId: trace.requestId, trace_id: trace.traceId, closeCode: code, durationMs: Math.round(performance.now() - started) }); } catch { /* No logging failure may affect a connection. */ }
    });
    ws.on("message", async (data, binary) => {
      if (peer.processing) {
        ws.close(1008, `Concurrent messages [${trace.requestId}]`);
        return;
      }
      peer.processing = true;
      try {
        if (binary) throw new Error("Binary messages unsupported");
        const message = realtimeClientMessageSchema.parse(
          JSON.parse(data.toString()),
        );
        if (!peer.ready) {
          if (message.type !== "authenticate")
            throw new Error("Authenticate first");
          peer.token = message.token;
          if (!(await authorize(ws, peer))) return;
          const current = await db.realtimeState();
          peer.ready = true;
          clearTimeout(timeout);
          send(ws, {
            type: "ready",
            protocol: 1,
            cursor: current,
            resources: peer.resources,
          });
        } else {
          if (message.type !== "check" || Date.now() - peer.lastCheck < 1000)
            throw new Error("Invalid check rate");
          peer.lastCheck = Date.now();
          if (await authorize(ws, peer))
            send(ws, { type: "state", cursor: await db.realtimeState() });
        }
      } catch (error) {
        ws.close(
          error?.code ? 1013 : 1008,
          `Invalid request or unavailable storage [${trace.requestId}]`,
        );
      } finally {
        peer.processing = false;
      }
    });
  });
  const heartbeat = setInterval(() => {
    const cache = new Map();
    for (const [ws, peer] of peers) {
      if (!peer.alive) {
        ws.terminate();
        continue;
      }
      peer.alive = false;
      ws.ping();
      if (peer.ready)
        void authorize(ws, peer, cache).catch(() =>
          ws.close(1013, `Storage unavailable [${peer.trace.requestId}]`),
        );
    }
  }, heartbeatMs);
  heartbeat.unref();
  return {
    async state(token) {
      const user = await identity(token);
      if (!user)
        throw Object.assign(new Error("Требуется вход"), { status: 401 });
      if (!allowedResources(user).length)
        throw Object.assign(new Error("Нет доступа"), { status: 403 });
      return { cursor: await db.realtimeState() };
    },
    async close() {
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(batch);
      server.off("upgrade", upgrade);
      for (const [ws] of peers) {
        ws.close(1012, "Server restart");
        ws.terminate();
      }
      await stopListener();
      await new Promise((resolve) => wss.close(resolve));
    },
  };
}
