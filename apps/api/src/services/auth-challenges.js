import crypto from "node:crypto";
import {
  generateTotpSecret,
  createTotpUri,
  verifyTotpCounter,
} from "../auth.js";
import { AuthPolicyError, secretEqual } from "./auth-transport.js";

export function createAuthChallenges({
  db,
  config,
  otpStore,
  mfaChallengeStore,
}) {
  const digest = (value) =>
    crypto.createHmac("sha256", config.jwtSecret).update(value).digest("hex");
  const failure = (code = "CHALLENGE_INVALID") =>
    new AuthPolicyError(
      "Код недействителен или срок его действия истёк",
      401,
      code,
    );
  const claimMfaCode = async (user, secret, code) => {
    const counter = verifyTotpCounter(secret, code);
    if (counter === null) throw failure("MFA_INVALID");
    if (
      !(await db.authUseMfaCounter(
        user.id,
        digest(`mfa-secret:${secret}`),
        counter,
      ))
    )
      throw new AuthPolicyError(
        "Код уже использован. Дождитесь следующего кода.",
        401,
        "MFA_CODE_REUSED",
      );
  };
  const createMfaChallenge = (
    user,
    client,
    { enroll = false, loginPurpose = "login" } = {},
  ) => {
    if (!["login", "tenant-password"].includes(loginPurpose)) throw failure();
    const token = crypto.randomUUID(),
      secret = enroll ? generateTotpSecret() : null;
    if (enroll) db.setUserTotpPending(user.id, secret);
    mfaChallengeStore.set(
      token,
      {
        userId: user.id,
        client,
        purpose: enroll ? "enroll" : loginPurpose,
        secret,
        attempts: 0,
        expiresAt: new Date(
          Date.now() + config.mfaChallengeTtlMs,
        ).toISOString(),
      },
      config.mfaChallengeTtlMs,
    );
    return enroll
      ? {
          mfaSetupRequired: true,
          enrollmentToken: token,
          secret,
          otpauthUrl: createTotpUri({
            issuer: config.totpIssuer,
            accountName: user.email ?? user.full_name,
            secret,
          }),
        }
      : { mfaRequired: true, mfaToken: token };
  };
  const verifyMfaChallenge = async (token, code, purpose) => {
    const entry = mfaChallengeStore.get(token);
    if (
      !entry ||
      entry.purpose !== purpose ||
      Date.parse(entry.expiresAt) <= Date.now()
    )
      throw failure();
    entry.attempts++;
    if (entry.attempts > 5) {
      mfaChallengeStore.delete(token);
      throw failure("MFA_ATTEMPTS_EXCEEDED");
    }
    mfaChallengeStore.set(
      token,
      entry,
      Date.parse(entry.expiresAt) - Date.now(),
    );
    const user = db.getUserById(entry.userId);
    if (!user || user.is_active !== 1) throw failure();
    const secret =
      purpose === "enroll" ? user.totp_pending_secret : user.totp_secret;
    if (
      purpose === "enroll"
        ? user.totp_enabled || !secretEqual(secret, entry.secret)
        : !user.totp_enabled
    )
      throw failure();
    await claimMfaCode(user, secret, code);
    const fresh = purpose === "enroll" ? db.enableUserTotp(user.id) : user;
    mfaChallengeStore.delete(token);
    return { user: fresh, client: entry.client };
  };
  const saveOtp = ({ userId, phone, code, channels }) => {
    const nonce = crypto.randomUUID(),
      expiresAt = new Date(Date.now() + config.tenantOtpTtlMs).toISOString();
    otpStore.set(
      phone,
      {
        nonce,
        codeHash: digest(`tenant-login:${userId}:${phone}:${nonce}:${code}`),
        expiresAt,
        attempts: 0,
        channels,
      },
      config.tenantOtpTtlMs,
    );
  };
  const verifyOtp = (phone, code, userId) => {
    const entry = otpStore.get(phone);
    if (!entry?.codeHash || Date.parse(entry.expiresAt) <= Date.now()) {
      otpStore.delete(phone);
      throw failure("OTP_EXPIRED");
    }
    entry.attempts++;
    if (entry.attempts > config.tenantOtpMaxAttempts) {
      otpStore.delete(phone);
      throw failure("OTP_ATTEMPTS_EXCEEDED");
    }
    otpStore.set(phone, entry, Date.parse(entry.expiresAt) - Date.now());
    if (
      !secretEqual(
        entry.codeHash,
        digest(`tenant-login:${userId}:${phone}:${entry.nonce}:${code}`),
      )
    )
      throw failure("OTP_INVALID");
    otpStore.delete(phone);
    return true;
  };
  return {
    claimMfaCode,
    createMfaChallenge,
    verifyMfaChallenge,
    saveOtp,
    verifyOtp,
  };
}
