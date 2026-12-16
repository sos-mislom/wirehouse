import { type FormEvent } from "react";
import { apiRequest } from "../../api/client";
import { clearSessionToken } from "../../platform/native";
import {
  acceptAuthentication,
  signInDevice,
  signOutAuthentication,
  waitForAuthenticationIdle,
  type AuthEnvelope,
} from "../../api/session";
import { disablePush } from "../../platform/push";
import { type SessionUser } from "../../shared/types";
import type { WorkspaceBase } from "../types";
import type { useDataActions } from "./data";
export function useAuthActions(
  deps: Pick<
    WorkspaceBase,
    | "mfaToken"
    | "staffAuthStep"
    | "setBusyAction"
    | "setError"
    | "staffForm"
    | "setMfaToken"
    | "setStaffAuthStep"
    | "setNotice"
    | "staffMfaForm"
    | "setStaffMfaForm"
    | "resetForm"
    | "t"
    | "setStaffForm"
    | "setResetForm"
    | "tenantForm"
    | "setTenantOtpRequested"
    | "session"
    | "setTotpSetup"
    | "totpSetup"
    | "setSession"
    | "setOverview"
    | "setTickets"
    | "setTicketComments"
    | "setTenantDetail"
    | "setManagerScreen"
    | "setSelectedUnitId"
    | "setServiceRecordId"
    | "setReadingNotification"
    | "setAccountingNotification"
    | "setDocumentNotification"
    | 'setAnnouncementNotification'
    | "setHandoverNotification"
    | "setTicketNotification"
    | "setTenantDetailTab"
    | "setSelectedChatTenantId"
    | "setChatMessages"
    | "setChatDraft"
    | "setCommentForm"
    | "setStaffCreateForm"
  > &
    Pick<ReturnType<typeof useDataActions>, "hydrateSession">,
) {
  const {
    mfaToken,
    staffAuthStep,
    setBusyAction,
    setError,
    staffForm,
    setMfaToken,
    setStaffAuthStep,
    setNotice,
    hydrateSession,
    staffMfaForm,
    setStaffMfaForm,
    resetForm,
    t,
    setStaffForm,
    setResetForm,
    tenantForm,
    setTenantOtpRequested,
    session,
    setTotpSetup,
    totpSetup,
    setSession,
    setOverview,
    setTickets,
    setTicketComments,
    setTenantDetail,
    setManagerScreen,
    setSelectedUnitId,
    setServiceRecordId,
    setReadingNotification,
    setAccountingNotification,
    setDocumentNotification,
    setAnnouncementNotification,
    setHandoverNotification,
    setTicketNotification,
    setTenantDetailTab,
    setSelectedChatTenantId,
    setChatMessages,
    setChatDraft,
    setCommentForm,
    setStaffCreateForm,
  } = deps;
  const handleStaffLogin = async (event: FormEvent) => {
    event.preventDefault();
    setBusyAction("staff-login");
    setError("");
    setTotpSetup(null);

    try {
      await waitForAuthenticationIdle();
      const result = await apiRequest<
        | AuthEnvelope
        | {
            mfaSetupRequired: true;
            enrollmentToken: string;
            secret: string;
            otpauthUrl: string;
          }
        | {
            mfaRequired: true;
            mfaToken: string;
            user: { email: string; fullName: string };
          }
      >("/api/auth/staff/login", {
        method: "POST",
        body: { ...staffForm, client: await signInDevice() },
      });
      setStaffForm((current) => ({ ...current, password: "" }));
      if ("mfaSetupRequired" in result) {
        setMfaToken(result.enrollmentToken);
        setTotpSetup({
          secret: result.secret,
          otpauthUrl: result.otpauthUrl,
          code: "",
          password: "",
        });
        setStaffAuthStep("mfa-enroll");
        setNotice("");
        return;
      }
      if ("mfaRequired" in result) {
        setMfaToken(result.mfaToken);
        setStaffAuthStep("mfa");
        setNotice("");
        return;
      }
      await acceptAuthentication(result);
      await hydrateSession(result.token);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error ? caughtError.message : "Login failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handleStaffMfaVerify = async (event: FormEvent) => {
    event.preventDefault();
    setBusyAction("staff-mfa");
    setError("");

    try {
      const enrolling = staffAuthStep === "mfa-enroll";
      const result = await apiRequest<AuthEnvelope>(
        enrolling ? "/api/auth/staff/enroll-2fa" : "/api/auth/staff/verify-2fa",
        {
          method: "POST",
          body: {
            ...(enrolling ? { enrollmentToken: mfaToken } : { mfaToken }),
            code: staffMfaForm.code,
          },
        },
      );
      setMfaToken("");
      setStaffMfaForm({ code: "" });
      setTotpSetup(null);
      setStaffAuthStep("password");
      await acceptAuthentication(result);
      await hydrateSession(result.token);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error ? caughtError.message : "2FA failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handlePasswordResetRequest = async (event: FormEvent) => {
    event.preventDefault();
    setBusyAction("reset-request");
    setError("");

    try {
      await apiRequest("/api/auth/password-reset/request", {
        method: "POST",
        body: {
          email: resetForm.email,
        },
      });
      setStaffAuthStep("reset-confirm");
      setNotice(t.auth.resetHint);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Password reset failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handlePasswordResetConfirm = async (event: FormEvent) => {
    event.preventDefault();
    setBusyAction("reset-confirm");
    setError("");

    try {
      await apiRequest("/api/auth/password-reset/confirm", {
        method: "POST",
        body: resetForm,
      });
      setStaffForm((current) => ({
        ...current,
        email: resetForm.email,
        password: "",
      }));
      setResetForm({ email: "", code: "", password: "" });
      setStaffAuthStep("password");
      setNotice(t.messages.saved);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Password reset failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handleTenantOtpRequest = async (event: FormEvent, sms = false) => {
    event.preventDefault();
    setBusyAction("tenant-request");
    setError("");
    setNotice("");

    try {
      await apiRequest("/api/auth/tenant/request-otp", {
        method: "POST",
        body: {
          phone: tenantForm.phone,
          ...(sms ? { channel: "sms" } : {}),
          client: await signInDevice(),
        },
      });
      setTenantOtpRequested(true);
      setNotice(sms ? "Если номер зарегистрирован, код придёт по СМС" : t.messages.otpSent);
      return true;
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Не удалось запросить код",
      );
      return false;
    } finally {
      setBusyAction("");
    }
  };

  const handleTenantVerify = async (event: FormEvent, onMfa: (token: string) => void) => {
    event.preventDefault();
    setBusyAction("tenant-verify");
    setError("");

    try {
      await waitForAuthenticationIdle();
      const result = await apiRequest<AuthEnvelope | { mfaRequired: true; mfaToken: string }>(
        "/api/auth/tenant/verify-otp",
        {
          method: "POST",
          body: { ...tenantForm, client: await signInDevice() },
        },
      );
      if ("mfaRequired" in result) {
        setNotice("");
        onMfa(result.mfaToken);
        return;
      }
      await acceptAuthentication(result);
      await hydrateSession(result.token);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Не удалось проверить код",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handleTotpSetup = async (password: string, code?: string) => {
    if (!session) {
      return;
    }

    setBusyAction("totp-setup");
    setError("");

    try {
      const result = await apiRequest<{ secret: string; otpauthUrl: string }>(
        "/api/auth/2fa/setup",
        {
          method: "POST",
          token: session.token,
          body: { password, ...(code ? { code } : {}) },
        },
      );
      setTotpSetup({
        ...result,
        code: "",
        password: "",
      });
    } catch (caughtError) {
      setError(
        caughtError instanceof Error ? caughtError.message : "2FA setup failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handleTotpConfirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!session || !totpSetup) {
      return;
    }

    setBusyAction("totp-confirm");
    setError("");

    try {
      const result = await apiRequest<{ user: SessionUser }>(
        "/api/auth/2fa/confirm",
        {
          method: "POST",
          token: session.token,
          body: {
            code: totpSetup.code,
          },
        },
      );
      setSession({
        ...session,
        user: result.user,
      });
      setTotpSetup(null);
      setNotice(t.messages.saved);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "2FA confirm failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handleTotpDisable = async (event: FormEvent) => {
    event.preventDefault();
    if (!session || !totpSetup) {
      return;
    }

    setBusyAction("totp-disable");
    setError("");

    try {
      const result = await apiRequest<{ user: SessionUser }>(
        "/api/auth/2fa/disable",
        {
          method: "POST",
          token: session.token,
          body: {
            password: totpSetup.password,
            code: totpSetup.code,
          },
        },
      );
      setSession({
        ...session,
        user: result.user,
      });
      setTotpSetup(null);
      setNotice(t.messages.saved);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "2FA disable failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handleLogout = () => {
    // Protected unsent work remains owned by this person. Signing in as a
    // different account never decrypts, displays or sends their queue.
    disablePush(session?.token);
    void signOutAuthentication(session?.token).catch(() => undefined);
    clearSessionToken();
    setSession(null);
    setTotpSetup(null);
    setMfaToken("");
    setStaffMfaForm({ code: "" });
    setStaffAuthStep("password");
    setOverview(null);
    setTickets([]);
    setTicketComments([]);
    setTenantDetail(null);
    setTenantOtpRequested(false);
    setManagerScreen("dashboard");
    setSelectedUnitId("");
    setServiceRecordId("");
    setReadingNotification(null);
    setAccountingNotification(null);
    setDocumentNotification(null);
    setAnnouncementNotification(null);
    setHandoverNotification(null);
    setTicketNotification(null);
    setTenantDetailTab("info");
    setSelectedChatTenantId("");
    setChatMessages([]);
    setChatDraft({
      content: "",
      audience: "internal",
    });
    setCommentForm({ content: "", audience: "internal" });
    setStaffCreateForm({
      fullName: "",
      email: "",
      phone: "",
      password: "",
      role: "worker",
      propertyId: "",
    });
    setNotice("");
    setError("");
  };
  return {
    handleStaffLogin,
    handleStaffMfaVerify,
    handlePasswordResetRequest,
    handlePasswordResetConfirm,
    handleTenantOtpRequest,
    handleTenantVerify,
    handleTotpSetup,
    handleTotpConfirm,
    handleTotpDisable,
    handleLogout,
  };
}
