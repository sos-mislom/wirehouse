import { createHash } from "node:crypto";

export const DNS_NAMESPACE = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
export function uuidV5(namespace, name) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(namespace))
    throw Error("Invalid UUID namespace");
  const digest = createHash("sha1")
    .update(Buffer.from(namespace.replaceAll("-", ""), "hex"))
    .update(name, "utf8")
    .digest();
  digest[6] = (digest[6] & 15) | 80;
  digest[8] = (digest[8] & 63) | 128;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
export const canonicalJson = (value) => JSON.stringify(canonical(value));
export const contentHash = (value) =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");
export function syntheticInn(sequence) {
  const digits = `99009${String(sequence).padStart(4, "0")}`;
  if (!/^\d{9}$/.test(digits)) throw Error("Synthetic INN sequence overflow");
  const weights = [2, 4, 10, 3, 5, 9, 4, 6, 8];
  return (
    digits +
    ((weights.reduce((sum, weight, i) => sum + weight * Number(digits[i]), 0) %
      11) %
      10)
  );
}
export function monthAt(asOf, offset = 0) {
  const [year, month] = asOf.slice(0, 7).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + offset, 1))
    .toISOString()
    .slice(0, 7);
}
export const monthEnd = (month) =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
    .toISOString()
    .slice(0, 10);
export const dayAt = (asOf, offset) =>
  new Date(Date.parse(asOf + "T12:00:00Z") + offset * 86400000).toISOString();
