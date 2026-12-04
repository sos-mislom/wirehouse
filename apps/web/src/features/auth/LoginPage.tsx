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
import { getAccessToken } from "../../api/session";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../../api/client";
import {
  acceptAuthentication,
  authClientDescriptor,
  waitForAuthenticationIdle,
  type AuthEnvelope,
} from "../../api/session";
export function LoginPage() {
  const [tenantPasswordMode, setTenantPasswordMode] = useState(false);
  const [tenantPassword, setTenantPassword] = useState("");
  const [tenantPasswordBusy, setTenantPasswordBusy] = useState(false);
  const [tenantPasswordMfa, setTenantPasswordMfa] = useState("");
  const [tenantPasswordCode, setTenantPasswordCode] = useState("");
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
    handleTenantVerify,
    handleTenantOtpRequest,
    setTenantForm,
    tenantForm,
    setNotice,
    hydrateSession,
    totpSetup,
  } = useWorkspaceContext();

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
              client: authClientDescriptor(),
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

  return (
    <main className="auth-shell auth-shell--mvp">
      <LoginSitePlan />
      <section className="login-card">
        <div className="login-head">
          <div className="login-brand">
            <div>
              <strong>{productBrand.name}</strong>
              <span>
                {isMobileApp ? mobileAudience : productBrand.subtitle}
              </span>
            </div>
          </div>
        </div>

        <div className="login-title">
          <p>
            {tenantConnectionOpen
              ? "Подключить мессенджер"
              : authMode === "staff"
                ? t.auth.staffTitle
                : tenantPasswordMode
                  ? "Вход с паролем"
                  : "Вход по телефону"}
          </p>
        </div>

        {!tenantConnectionOpen &&
          (!isMobileApp ||
            (mobileAllowsPhoneLogin && mobileAllowsPasswordLogin)) && (
            <WorkspaceTabs
              label="Способ входа"
              value={authMode}
              onChange={(value) =>
                setAuthMode(value === "tenant" ? "tenant" : "staff")
              }
              // In the app people choose who they are; the browser keeps the
              // sign-in method labels its users already know.
              items={
                isMobileApp
                  ? [
                      { id: "tenant", label: "Клиент" },
                      { id: "staff", label: "Сотрудник" },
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
        {error && getAccessToken() && (
          <Button onClick={() => void hydrateSession(getAccessToken()!)}>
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
                <label>
                  <span>{t.auth.mfaCode}</span>
                  <Input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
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
                    name="code"
                    onChange={handleFieldChange(setResetForm)}
                    value={resetForm.code}
                  />
                </label>
                <label>
                  <span>{t.auth.newPassword}</span>
                  <Input
                    name="password"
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
              onSubmit={
                tenantPasswordMode
                  ? tenantPasswordLogin
                  : tenantOtpRequested
                    ? handleTenantVerify
                    : handleTenantOtpRequest
              }
            >
              <label>
                <span>{t.auth.phone}</span>
                <Input
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  required
                  readOnly={tenantPasswordMode && Boolean(tenantPasswordMfa)}
                  placeholder="+7 999 123-45-67"
                  onChange={handleFieldChange(setTenantForm)}
                  value={tenantForm.phone}
                />
              </label>
              {tenantPasswordMode ? (
                <label>
                  <span>
                    {tenantPasswordMfa ? t.auth.mfaCode : t.auth.password}
                  </span>
                  <Input
                    name={tenantPasswordMfa ? "code" : "password"}
                    type={tenantPasswordMfa ? "text" : "password"}
                    autoComplete={
                      tenantPasswordMfa ? "one-time-code" : "current-password"
                    }
                    inputMode={tenantPasswordMfa ? "numeric" : undefined}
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
                  tenantPasswordMode
                    ? tenantPasswordBusy
                    : busyAction === "tenant-request" ||
                      busyAction === "tenant-verify" ||
                      !tenantOnboarding?.channels.some(
                        (channel) => channel.enabled,
                      )
                }
                type="submit"
              >
                {tenantPasswordMode
                  ? tenantPasswordMfa
                    ? t.auth.verifyMfa
                    : t.auth.signIn
                  : tenantOtpRequested
                    ? t.auth.verifyOtp
                    : t.auth.requestOtp}
              </Button>
              {!tenantPasswordMode && !tenantOtpRequested && (
                <p className="auth-delivery-hint">
                  Код придёт в подключённый Telegram или VK.
                </p>
              )}
            </form>
            <Button
              variant="text"
              type="button"
              className="text-button"
              disabled={tenantPasswordBusy}
              onClick={() => {
                setTenantPasswordMode((value) => !value);
                setTenantPassword("");
                setTenantPasswordMfa("");
                setTenantPasswordCode("");
                setError("");
                setNotice("");
              }}
            >
              {tenantPasswordMode ? "Получить код" : "Войти с паролем"}
            </Button>
            <div className="auth-connect-link">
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
            </div>
          </>
        )}
      </section>
    </main>
  );
}
