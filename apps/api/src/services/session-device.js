import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import ip3country from "ip3country";

ip3country.init();

// The DB1.LITE data bundled in ip3country is matched locally. IPv6 stays
// visible as an address when this IPv4 database has no location to report.
export function sessionCountryCode(ip) {
  if (typeof ip !== "string" || isIP(ip) !== 4) return null;
  const code = ip3country.lookupStr(ip);
  return code && /^[A-Z]{2}$/.test(code) ? code : null;
}

const browsers = [
  [/Edg(?:e|A|iOS)?\//, "Edge"], [/SamsungBrowser\//, "Samsung Internet"],
  [/YaBrowser\//, "Яндекс Браузер"], [/(?:OPR|Opera)\//, "Opera"],
  [/(?:Firefox|FxiOS)\//, "Firefox"], [/(?:Chrome|CriOS)\//, "Chrome"], [/Safari\//, "Safari"],
];
const systems = [
  [/iPad|iPhone|iPod/, "iOS"], [/Android/, "Android"], [/Windows/, "Windows"],
  [/CrOS/, "ChromeOS"], [/Macintosh|Mac OS X/, "macOS"], [/Linux/, "Linux"],
];

export function sessionDeviceDetails(request, transport, kind, signature, userId, secret) {
  const ua = String(request?.headers?.["user-agent"] ?? "").slice(0, 1024);
  const system = systems.find(([pattern]) => pattern.test(ua))?.[1];
  const browser = browsers.find(([pattern]) => pattern.test(ua))?.[1];
  const name = kind === "native" ? (system ? "bytrix" : null) : browser;
  const label = [name, system].filter(Boolean).join(" · ") || null;
  const tablet = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua));
  const mobile = /Mobile|iPhone|iPod/i.test(ua) || request?.headers?.["sec-ch-ua-mobile"] === "?1";
  const address = request ? transport.clientIp(request) : "";
  return {
    ip: isIP(address) ? address : null,
    deviceKind: tablet ? "tablet" : mobile || kind === "native" ? "phone" : system || browser ? "computer" : null,
    label,
    fingerprint: typeof signature === "string" && /^[a-f0-9]{64}$/.test(signature)
      ? createHmac("sha256", secret).update(`session-details-v1:${userId}:${signature}`).digest("hex").slice(0, 24)
      : null,
  };
}
