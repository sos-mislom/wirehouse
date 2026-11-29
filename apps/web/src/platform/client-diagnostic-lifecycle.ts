export type DiagnosticKind =
  "runtime" | "unhandled_rejection" | "native_bridge" | "network_exhausted";
export type DiagnosticPlatform = "web" | "android" | "ios" | "windows";
type Identity = { userId: string; sessionId: string };
type Session = Identity & { token: string; expiresAt: string };
const kinds = new Set<DiagnosticKind>([
  "runtime",
  "unhandled_rejection",
  "native_bridge",
  "network_exhausted",
]);
const platforms = new Set<DiagnosticPlatform>([
  "web",
  "android",
  "ios",
  "windows",
]);

// No Error/Event/URL/body is accepted by this boundary, even for a local buffer.
// One coded report may be in flight, with no persistent queue or automatic retry.
export function createClientDiagnosticReporter(options: {
  url: string;
  identity: Identity;
  platform: DiagnosticPlatform;
  releaseVersion: string;
  session: () => Session | null;
  fetchImpl?: typeof fetch;
  clock?: () => number;
}) {
  const fetchImpl = options.fetchImpl ?? fetch,
    clock = options.clock ?? Date.now;
  let closed = false,
    lastAttempt = -Infinity,
    pending: AbortController | null = null;
  const releaseVersion =
    /^(?:unknown|[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:[-+][A-Za-z0-9.-]{1,50})?)$/.test(
      options.releaseVersion,
    )
      ? options.releaseVersion
      : "unknown";
  const platform = platforms.has(options.platform) ? options.platform : "web";
  return {
    report(kind: DiagnosticKind, origin?: Identity | null): void {
      if (
        closed ||
        pending ||
        !kinds.has(kind) ||
        clock() - lastAttempt < 30000
      )
        return;
      if (
        origin !== undefined &&
        (!origin ||
          origin.userId !== options.identity.userId ||
          origin.sessionId !== options.identity.sessionId)
      )
        return;
      let session: Session | null;
      try {
        session = options.session();
      } catch {
        return;
      }
      if (
        !session ||
        session.userId !== options.identity.userId ||
        session.sessionId !== options.identity.sessionId ||
        !Number.isFinite(Date.parse(session.expiresAt)) ||
        Date.parse(session.expiresAt) <= clock()
      )
        return;
      lastAttempt = clock();
      const controller = new AbortController();
      pending = controller;
      // Only the three selected scalar codes enter the request. No event object
      // is spread or serialized and failed reports cannot report themselves.
      try {
        const traceId = Array.from(
          crypto.getRandomValues(new Uint8Array(16)),
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join("");
        void fetchImpl(options.url, {
          method: "POST",
          credentials: "omit",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.token}`,
            "X-Trace-ID": traceId,
          },
          body: JSON.stringify({ kind, platform, releaseVersion }),
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(10000),
          ]),
        })
          .catch(() => undefined)
          .finally(() => {
            if (pending === controller) pending = null;
          });
      } catch {
        if (pending === controller) pending = null;
      }
    },
    dispose() {
      closed = true;
      pending?.abort();
      pending = null;
    },
  };
}
