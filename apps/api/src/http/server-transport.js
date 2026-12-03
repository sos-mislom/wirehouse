import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";

export function createApiServer(handler, env = process.env) {
  const { API_TLS_CERT_FILE: cert, API_TLS_KEY_FILE: key } = env;
  if (!cert && !key) return http.createServer(handler);
  if (!cert || !key) throw new Error("Both API TLS certificate and key files are required");
  return https.createServer({ cert: readFileSync(cert), key: readFileSync(key), minVersion: "TLSv1.2" }, handler);
}
