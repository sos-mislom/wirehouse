let pending: Promise<string | undefined> | undefined;
let installation: string | undefined;

// Keep the library and its raw observations on this origin; only an
// installation-scoped digest travels to our own authentication service.
export async function sessionFingerprint(deviceId: string) {
  if (typeof window === "undefined" || !window.document || !globalThis.crypto?.subtle) return;
  if (!pending || installation !== deviceId) {
    installation = deviceId;
    pending = (async () => {
      const { load } = await import("@fingerprintjs/fingerprintjs");
      const options = { delayFallback: 50, monitoring: false };
      const agent = await load(options);
      const { visitorId } = await agent.get();
      const data = new TextEncoder().encode(`bytrix-v1:${location.origin}:${deviceId}:${visitorId}`);
      const digest = await crypto.subtle.digest("SHA-256", data);
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    })().catch(() => undefined);
  }
  // A slow or restricted browser can sign in while the digest is pending.
  let timer: number | undefined;
  try {
    return await Promise.race([pending, new Promise<undefined>(resolve => {
      timer = window.setTimeout(() => resolve(undefined), 400);
    })]);
  } finally {
    window.clearTimeout(timer);
  }
}
