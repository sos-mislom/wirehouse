import { z } from "zod";
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/).optional();
export const authClientInput = z.strictObject({
  transport: z.enum(["web", "native"]),
  deviceId: z.uuid(),
  fingerprint,
  deviceLabel: z.string().trim().min(1).max(100),
});
export const refreshInput = z.strictObject({
  refreshToken: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  rotationId: z.uuid(),
  fingerprint,
});
export const sessionRevokeInput = z.strictObject({});
export type AuthClient = z.infer<typeof authClientInput>;
export type AuthEnvelope = {
  token: string;
  sessionId: string;
  userId: string;
  expiresAt: string;
  csrfToken?: string;
  refreshToken?: string;
};
export type AuthSessionView = {
  id: string;
  deviceLabel: string;
  transport: "web" | "native";
  createdAt: string;
  lastSeenAt: string;
  deviceKind?: "computer" | "phone" | "tablet" | null;
  ip?: string | null;
  countryCode?: string | null;
  fingerprint?: string | null;
  expiresAt: string;
  revokedAt: string | null;
  current: boolean;
  blocked: boolean;
};
