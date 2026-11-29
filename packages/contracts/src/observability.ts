import { z } from "zod";

export const clientDiagnosticInput = z.strictObject({
  kind: z.enum(["runtime", "unhandled_rejection", "native_bridge", "network_exhausted"]),
  platform: z.enum(["web", "android", "ios", "windows"]),
  releaseVersion: z.string().regex(/^(?:unknown|[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:[-+][A-Za-z0-9.-]{1,50})?)$/),
});

export const observabilityRequestSpecs = [{
  method: "POST", path: /^\/api\/diagnostics$/, schema: clientDiagnosticInput,
}];
