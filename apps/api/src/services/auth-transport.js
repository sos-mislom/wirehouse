import crypto from "node:crypto";
import net from "node:net";

export class AuthPolicyError extends Error {
  constructor(message, status = 401, code = "AUTHENTICATION_REQUIRED") {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const secretEqual = (left, right) => {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left),
    b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
export function createAuthTransport(config) {
  const production = process.env.NODE_ENV === "production";
  const cookieName = production
    ? "__Host-warehouse_refresh"
    : "warehouse_refresh";
  const allowed = new Set(config.authAllowedOrigins ?? []);
  const trusted = new net.BlockList();
  for (const value of config.authTrustedProxyCidrs ?? [
    "127.0.0.0/8",
    "::1/128",
  ]) {
    const [ip, bits] = value.split("/");
    const family = net.isIP(ip);
    if (!family) throw Error("Invalid authentication trusted proxy address");
    if (bits === undefined)
      trusted.addAddress(ip, family === 4 ? "ipv4" : "ipv6");
    else trusted.addSubnet(ip, Number(bits), family === 4 ? "ipv4" : "ipv6");
  }
  const trustedPeer = (request) => {
    const ip = String(request.socket?.remoteAddress ?? "").replace(
      /^::ffff:/,
      "",
    );
    const family = net.isIP(ip);
    return Boolean(family && trusted.check(ip, family === 4 ? "ipv4" : "ipv6"));
  };
  const requestOrigin = (request) => {
    const scheme =
      request.socket?.encrypted ||
      (trustedPeer(request) && request.headers["x-forwarded-proto"] === "https")
        ? "https:"
        : "http:";
    try {
      return new URL(`${scheme}//${request.headers.host}`).origin;
    } catch {
      return "";
    }
  };
  const isAllowedOrigin = (request) => {
    const origin = request.headers.origin;
    if (!origin) return false;
    if (
      [
        "capacitor://localhost",
        "https://localhost",
        "http://localhost",
      ].includes(origin)
    )
      return true;
    if (origin === requestOrigin(request) || allowed.has(origin)) return true;
    if (!production) {
      try {
        const url = new URL(origin);
        return (
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
          ["http:", "https:"].includes(url.protocol)
        );
      } catch {}
    }
    return false;
  };
  const assertOrigin = (request, { required = false } = {}) => {
    if (
      (required && !request.headers.origin) ||
      (request.headers.origin && !isAllowedOrigin(request))
    )
      throw new AuthPolicyError(
        "Недопустимый источник запроса",
        403,
        "AUTH_ORIGIN_DENIED",
      );
  };
  const configureCors = (request, response) => {
    if (isAllowedOrigin(request)) {
      response.setHeader("Access-Control-Allow-Origin", request.headers.origin);
      response.setHeader("Access-Control-Allow-Credentials", "true");
      response.setHeader("Vary", "Origin");
    }
  };
  const readCookie = (request) => {
    const part = String(request.headers.cookie ?? "")
      .split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith(`${cookieName}=`));
    return part?.slice(cookieName.length + 1) ?? null;
  };
  const cookie = (value, maxAge) =>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${production ? "; Secure" : ""}`;
  const writeCookie = (response, value, maxAge) =>
    response.setHeader("Set-Cookie", cookie(value, maxAge));
  const csrfToken = (sessionId) =>
    crypto
      .createHmac("sha256", config.jwtSecret)
      .update(`warehouse-csrf-v1:${sessionId}`)
      .digest("base64url");
  const assertCsrf = (request, sessionId) => {
    assertOrigin(request, { required: true });
    if (!secretEqual(request.headers["x-csrf-token"], csrfToken(sessionId)))
      throw new AuthPolicyError(
        "Обновите страницу и повторите действие",
        403,
        "CSRF_REQUIRED",
      );
  };
  const clientIp = (request) => {
    const direct = String(request.socket?.remoteAddress ?? "unknown").replace(
      /^::ffff:/,
      "",
    );
    const forwarded = request.headers["x-real-ip"];
    return trustedPeer(request) &&
      typeof forwarded === "string" &&
      net.isIP(forwarded)
      ? forwarded
      : direct;
  };
  return {
    cookieName,
    isAllowedOrigin,
    assertOrigin,
    configureCors,
    readCookie,
    writeCookie,
    csrfToken,
    assertCsrf,
    clientIp,
  };
}
