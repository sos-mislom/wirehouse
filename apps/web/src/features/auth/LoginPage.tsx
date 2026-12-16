import { DismissibleMessage } from "../../ui";
import { MessengerButtons } from "../../MessengerButtons";
import {
  isMobileApp,
  mobileAllowsPasswordLogin,
  mobileAllowsPhoneLogin,
  mobileAudience,
} from "../../mobile-product";
import { useWorkspaceContext } from "../../app/WorkspaceContext";
import { Button, Input } from "../../ui";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { LoginSitePlan } from "./LoginSitePlan";
import { getAccessToken, restoreAuthentication } from "../../api/session";
import { SESSION_RESTORE_DEFERRED } from "../../state/actions/data";
import { useEffect, useState, type FormEvent } from "react";
import { useKeepFocusedFieldVisible } from "../../ui/useKeepFocusedFieldVisible";
import { apiRequest } from "../../api/client";
import {
  acceptAuthentication,
  signInDevice,
  waitForAuthenticationIdle,
  type AuthEnvelope,
} from "../../api/session";
export function LoginPage() {
  const [tenantPasswordMode, setTenantPasswordMode] = useState(false);
  const [tenantPassword, setTenantPassword] = useState("");
  const [tenantPasswordBusy, setTenantPasswordBusy] = useState(false);
  const [tenantPasswordMfa, setTenantPasswordMfa] = useState("");
  const [tenantPasswordCode, setTenantPasswordCode] = useState("");
  const [smsSelected, setSmsSelected] = useState(false);
  const [retryAt, setRetryAt] = useState(0);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const {
    session,
    overview,
    productBrand,
    tenantConnectionOpen,
    authMode,
    t,
    setAuthMode,
    error,
    notice,
    staffAuthStep,
    handleStaffLogin,
    handleFieldChange,
    setStaffForm,
    staffForm,
    busyAction,
    setResetForm,
    setStaffAuthStep,
    handleStaffMfaVerify,
    setStaffMfaForm,
    staffMfaForm,
    handlePasswordResetRequest,
    resetForm,
    handlePasswordResetConfirm,
    tenantOnboarding,
    setTenantConnectionOpen,
    setError,
    tenantOtpRequested,
    setTenantOtpRequested,
    handleTenantVerify,
    handleTenantOtpRequest,
    setTenantForm,
    tenantForm,
    setNotice,
    hydrateSession,
    totpSetup,
  } = useWorkspaceContext();
  useKeepFocusedFieldVisible();
  const messengerEnabled = tenantOnboarding?.messengerOtpEnabled ??
    tenantOnboarding?.channels.some(channel => channel.enabled);
  const smsEnabled = Boolean(tenantOnboarding?.smsEnabled);
  const useSms = smsEnabled && (smsSelected || !messengerEnabled);
  const otpBusy = busyAction === "tenant-request" || busyAction === "tenant-verify";

  useEffect(() => {
    if (!retryAt) return;
    function tick() {
      const seconds = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
      setWaitSeconds(seconds);
      if (!seconds) setRetryAt(0);
    }
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [retryAt]);

  function resetOtp() {
    setTenantOtpRequested(false);
    setTenantForm(form => ({ ...form, otp: "" }));
    setNotice("");
    setError("");
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    if (otpBusy) return;
    if (tenantOtpRequested) {
      await handleTenantVerify(event, token => {
        resetOtp();
        setTenantPasswordMfa(token);
      });
    } else if (await handleTenantOtpRequest(event, useSms)) {
      if (useSms) setRetryAt(Date.now() + 60_000);
    }
  }

  useEffect(() => {
    setTenantPasswordMode(false);
    setTenantPassword("");
    setTenantPasswordMfa("");
    setTenantPasswordCode("");
  }, [authMode, tenantConnectionOpen]);

  async function tenantPasswordLogin(event: FormEvent) {
    event.preventDefault();
    if (tenantPasswordBusy) return;
    setTenantPasswordBusy(true);
    setError("");
    setNotice("");
    try {
      await waitForAuthenticationIdle();
      const result = tenantPasswordMfa
        ? await apiRequest<AuthEnvelope>(
            "/api/auth/tenant/verify-password-2fa",
            {
              method: "POST",
              body: { mfaToken: tenantPasswordMfa, code: tenantPasswordCode },
            },
          )
        : await apiRequest<
            AuthEnvelope | { mfaRequired: true; mfaToken: string }
          >("/api/auth/tenant/password-login", {
            method: "POST",
            body: {
              phone: tenantForm.phone,
              password: tenantPassword,
              client: await signInDevice(),
            },
          });
      setTenantPassword("");
      if ("mfaRequired" in result) {
        setTenantPasswordMfa(result.mfaToken);
        return;
      }
      await acceptAuthentication(result);
      await hydrateSession(result.token);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Не удалось войти");
    } finally {
      setTenantPasswordBusy(false);
    }
  }

  // The 2FA code step is its own screen: no "who are you" tabs, a hint where
  // the code comes from and a way back.
  const secondStep =
    (authMode === "staff" && (staffAuthStep === "mfa" || staffAuthStep === "mfa-enroll")) ||
    (authMode === "tenant" && Boolean(tenantPasswordMfa));
  return (
    <main className="auth-shell auth-shell--mvp">
      <LoginSitePlan />
      <section className="login-card">
        <div className="login-head">
          <div className="login-brand">
            <div>
              <strong>{productBrand.name}</strong>
              <span>
                {isMobileApp ? mobileAudience : productBrand.tagline}
              </span>
            </div>
          </div>
        </div>

        <div className="login-title">
          <p>
            {tenantConnectionOpen
              ? "Подключить мессенджер"
              : secondStep
                ? "Подтверждение входа"
                : authMode === "staff"
                ? t.auth.staffTitle
                : tenantPasswordMode
                  ? "Вход с паролем"
                  : "Вход по телефону"}
          </p>
        </div>

        {!tenantConnectionOpen &&
          !secondStep &&
          (!isMobileApp ||
            (mobileAllowsPhoneLogin && mobileAllowsPasswordLogin)) && (
            <WorkspaceTabs
              label="Способ входа"
              value={authMode}
              onChange={(value) => {
                if (otpBusy || tenantPasswordBusy) return;
                resetOtp();
                setAuthMode(value === "tenant" ? "tenant" : "staff");
              }}
              // People choose who they are; the sign-in method is chosen
              // inside (phone or password for tenants). Same words on the
              // site and in the app; the app lists tenants first.
              items={
                isMobileApp
                  ? [
                      { id: "tenant", label: t.auth.tenantTab },
                      { id: "staff", label: t.auth.staffTab },
                    ]
                  : [
                      { id: "staff", label: t.auth.staffTab },
                      { id: "tenant", label: t.auth.tenantTab },
                    ]
              }
            />
          )}

        {error ? (
          <DismissibleMessage message={error} className="banner banner--error" role="alert" />
        ) : null}
        {error && (getAccessToken() || error === SESSION_RESTORE_DEFERRED) && (
          <Button
            onClick={() =>
              void (async () => {
                // In the browser the access token lives in memory; after a
                // failed restore only the HttpOnly session cookie remains.
                const token =
                  getAccessToken() ??
                  (await restoreAuthentication().catch(() => null));
                if (token) await hydrateSession(token);
              })()
            }
          >
            Повторить подключение
          </Button>
        )}
        {notice ? (
          <DismissibleMessage message={notice} className="banner banner--notice" role="status" />
        ) : null}

        {authMode === "staff" ? (
          <>
            {staffAuthStep === "password" ? (
              <form className="auth-form" onSubmit={handleStaffLogin}>
                <label>
                  <span>{t.auth.email}</span>
                  <Input
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="username"
                    required
                    onChange={handleFieldChange(setStaffForm)}
                    placeholder="name@company.ru"
                    value={staffForm.email}
                  />
                </label>
                <label>
                  <span>{t.auth.password}</span>
                  <Input
                    name="password"
                    autoComplete="current-password"
                    required
                    onChange={handleFieldChange(setStaffForm)}
                    type="password"
                    value={staffForm.password}
                  />
                </label>
                <Button
                  variant="primary"
                  className="primary-button"
                  disabled={busyAction === "staff-login"}
                  type="submit"
                >
                  {t.auth.signIn}
                </Button>
                <Button
                  variant="text"
                  className="text-button text-button--neutral"
                  onClick={() => {
                    setResetForm((current) => ({
                      ...current,
                      email: staffForm.email,
                    }));
                    setStaffAuthStep("reset-request");
                  }}
                  type="button"
                >
                  {t.auth.forgotPassword}
                </Button>
              </form>
            ) : null}

            {staffAuthStep === "mfa" || staffAuthStep === "mfa-enroll" ? (
              <form className="auth-form" onSubmit={handleStaffMfaVerify}>
                {staffAuthStep === "mfa-enroll" && totpSetup ? (
                  <>
                    <h2>Защитите вход администратора</h2>
                    <p className="auth-inline-copy">
                      Добавьте этот ключ в приложение для одноразовых кодов и
                      введите полученный шестизначный код.
                    </p>
                    <label>
                      <span>Ключ настройки</span>
                      <Input
                        readOnly
                        value={totpSetup.secret}
                        onFocus={(event) => event.currentTarget.select()}
                      />
                    </label>
                    <a href={totpSetup.otpauthUrl}>
                      Открыть приложение для кодов
                    </a>
                  </>
                ) : null}
                {staffAuthStep === "mfa" && (
                  <p className="auth-inline-copy">
                    Откройте приложение для одноразовых кодов (Яндекс Ключ,
                    Google Authenticator или другое, где вы настраивали вход) и
                    введите 6 цифр для bytrix.
                  </p>
                )}
                <label>
                  <span>Код из приложения</span>
                  <Input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    autoFocus
                    required
                    name="code"
                    onChange={handleFieldChange(setStaffMfaForm)}
                    value={staffMfaForm.code}
                  />
                </label>
                <Button
                  variant="primary"
                  className="primary-button"
                  disabled={busyAction === "staff-mfa"}
                  type="submit"
                >
                  {t.auth.verifyMfa}
                </Button>
                <Button
                  variant="text"
                  className="text-button text-button--neutral"
                  type="button"
                  disabled={busyAction === "staff-mfa"}
                  onClick={() => {
                    setStaffMfaForm((current) => ({ ...current, code: "" }));
                    setStaffAuthStep("password");
                  }}
                >
                  ← Назад к паролю
                </Button>
              </form>
            ) : null}

            {staffAuthStep === "reset-request" ? (
              <form className="auth-form" onSubmit={handlePasswordResetRequest}>
                <h2>{t.auth.resetTitle}</h2>
                <p className="auth-inline-copy">{t.auth.resetHint}</p>
                <label>
                  <span>{t.auth.email}</span>
                  <Input
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="username"
                    onChange={handleFieldChange(setResetForm)}
                    value={resetForm.email}
                  />
                </label>
                <Button
                  variant="primary"
                  className="primary-button"
                  disabled={busyAction === "reset-request"}
                  type="submit"
                >
                  {t.auth.requestReset}
                </Button>
                <Button
                  variant="text"
                  className="text-button text-button--neutral"
                  onClick={() => setStaffAuthStep("password")}
                  type="button"
                >
                  {t.auth.backToLogin}
                </Button>
              </form>
            ) : null}

            {staffAuthStep === "reset-confirm" ? (
              <form className="auth-form" onSubmit={handlePasswordResetConfirm}>
                <h2>{t.auth.resetTitle}</h2>
                <label>
                  <span>{t.auth.resetCode}</span>
                  <Input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    name="code"
                    onChange={handleFieldChange(setResetForm)}
                    value={resetForm.code}
                  />
                </label>
                <label>
                  <span>{t.auth.newPassword}</span>
                  <Input
                    name="password"
                    autoComplete="new-password"
                    onChange={handleFieldChange(setResetForm)}
                    type="password"
                    value={resetForm.password}
                  />
                </label>
                <Button
                  variant="primary"
                  className="primary-button"
                  disabled={busyAction === "reset-confirm"}
                  type="submit"
                >
                  {t.auth.confirmReset}
                </Button>
                <Button
                  variant="text"
                  className="text-button text-button--neutral"
                  onClick={() => setStaffAuthStep("password")}
                  type="button"
                >
                  {t.auth.backToLogin}
                </Button>
              </form>
            ) : null}
          </>
        ) : tenantConnectionOpen ? (
          <section className="messenger-setup">
            {tenantOnboarding ? (
              <MessengerButtons
                channels={tenantOnboarding.channels}
                showInstructions
              />
            ) : (
              <p className="auth-delivery-hint" role="status">
                Загружаем доступные способы подключения…
              </p>
            )}
            <Button
              variant="text"
              className="text-button messenger-back"
              type="button"
              onClick={() => {
                setTenantConnectionOpen(false);
                setError("");
              }}
            >
              ← Ко входу
            </Button>
          </section>
        ) : (
          <>
            <form
              className="auth-form"
              onSubmit={tenantPasswordMode || tenantPasswordMfa ? tenantPasswordLogin : submitCode}
            >
              <label>
                <span>{t.auth.phone}</span>
                <Input
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  required
                  readOnly={Boolean(tenantPasswordMfa) || tenantOtpRequested || otpBusy}
                  placeholder="+7 999 123-45-67"
                  onChange={handleFieldChange(setTenantForm)}
                  value={tenantForm.phone}
                />
              </label>
              {!tenantPasswordMode && !tenantPasswordMfa && !tenantOtpRequested &&
                smsEnabled && messengerEnabled && (
                  <WorkspaceTabs
                    label="Куда отправить код"
                    value={useSms ? "sms" : "messenger"}
                    onChange={value => {
                      if (otpBusy) return;
                      setSmsSelected(value === "sms");
                      setError("");
                    }}
                    items={[
                      { id: "messenger", label: "Мессенджер" },
                      { id: "sms", label: "СМС" },
                    ]}
                  />
                )}
              {tenantPasswordMode || tenantPasswordMfa ? (
                <label>
                  <span>
                    {tenantPasswordMfa ? "Код из приложения" : t.auth.password}
                  </span>
                  <Input
                    // A new field for the code, so it takes the focus.
                    key={tenantPasswordMfa ? "code" : "password"}
                    name={tenantPasswordMfa ? "code" : "password"}
                    type={tenantPasswordMfa ? "text" : "password"}
                    autoComplete={
                      tenantPasswordMfa ? "one-time-code" : "current-password"
                    }
                    inputMode={tenantPasswordMfa ? "numeric" : undefined}
                    autoFocus={Boolean(tenantPasswordMfa)}
                    pattern={tenantPasswordMfa ? "[0-9]{6}" : undefined}
                    maxLength={tenantPasswordMfa ? 6 : 256}
                    required
                    value={
                      tenantPasswordMfa ? tenantPasswordCode : tenantPassword
                    }
                    onChange={(event) =>
                      tenantPasswordMfa
                        ? setTenantPasswordCode(event.target.value)
                        : setTenantPassword(event.target.value)
                    }
                  />
                </label>
              ) : tenantOtpRequested ? (
                <label>
                  <span>{t.auth.otp}</span>
                  <Input
                    name="otp"
                    autoFocus
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    pattern="[0-9]{6}"
                    maxLength={6}
                    onChange={handleFieldChange(setTenantForm)}
                    value={tenantForm.otp}
                  />
                </label>
              ) : null}
              <Button
                variant="primary"
                className="primary-button"
                disabled={
                  tenantPasswordMode || tenantPasswordMfa
                    ? tenantPasswordBusy
                    : otpBusy || (!tenantOtpRequested &&
                      (!messengerEnabled && !useSms || useSms && waitSeconds > 0))
                }
                type="submit"
              >
                {tenantPasswordMode || tenantPasswordMfa
                  ? tenantPasswordMfa
                    ? t.auth.verifyMfa
                    : t.auth.signIn
                  : tenantOtpRequested
                    ? t.auth.verifyOtp
                    : useSms
                      ? waitSeconds ? `Повторить через ${waitSeconds} с` : "Получить код по СМС"
                      : t.auth.requestOtp}
              </Button>
              {tenantPasswordMfa && (
                <p className="auth-delivery-hint">
                  Введите 6 цифр из приложения для одноразовых кодов, где вы
                  настраивали вход в bytrix.
                </p>
              )}
              {!tenantPasswordMode && !tenantPasswordMfa && tenantOtpRequested && (
                <Button variant="text" type="button" className="text-button"
                  disabled={otpBusy} onClick={resetOtp}>
                  Изменить номер или способ входа
                </Button>
              )}
              {!tenantPasswordMode && !tenantPasswordMfa && !tenantOtpRequested && !useSms && messengerEnabled && (
                <p className="auth-delivery-hint">
                  Код придёт в подключённый мессенджер.
                </p>
              )}
              <Button
                variant="text"
                type="button"
                className="text-button"
                disabled={tenantPasswordBusy || otpBusy}
                onClick={() => {
                  resetOtp();
                  if (!tenantPasswordMfa) setTenantPasswordMode((value) => !value);
                  setTenantPassword("");
                  setTenantPasswordMfa("");
                  setTenantPasswordCode("");
                }}
              >
                {tenantPasswordMfa ? "← Назад" : tenantPasswordMode ? "Получить код" : "Войти с паролем"}
              </Button>
            </form>
            {!tenantPasswordMfa && !tenantOtpRequested && tenantOnboarding?.channels.some(channel => channel.enabled) && <div className="auth-connect-link">
              <span>Впервые здесь?</span>
              <Button
                variant="text"
                type="button"
                className="text-button"
                disabled={!tenantOnboarding}
                onClick={() => {
                  setTenantConnectionOpen(true);
                  setError("");
                  setNotice("");
                }}
              >
                Подключить мессенджер
              </Button>
            </div>}
          </>
        )}
      </section>
    </main>
  );
}
