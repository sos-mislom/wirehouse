import { useWorkspace } from "../../app/WorkspaceContext";
import { BotLinkPanel } from "../../MessengerButtons";
import { Button, Input } from "../../ui";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { useWorkspaceViewState } from "../../ui/useWorkspaceViewState";
import {
  permissionLabels,
  Permission,
} from "../../../../../packages/contracts/src/permissions";
import "./management-mobile.css";
import { useState } from "react";
import { countLabel, formatPhone } from "../../shared/format";
import { roleNames } from "../operations/shared";
import { SessionManager } from "../auth/SessionManager";
export function ManagerProfile() {
  const [setupPassword, setSetupPassword] = useState("");
  const {
    managerUi,
    session,
    t,
    selectedProperty,
    overview,
    handleLogout,
    totpSetup,
    busyAction,
    handleTotpSetup,
    handleTotpConfirm,
    setTotpSetup,
    handleTotpDisable,
  } = useWorkspace();
  const [view, setView] = useWorkspaceViewState(
    `wirehouse.profile.view:${session.user.id}`,
    "profile",
    ["profile", "access", "security", "messengers"] as const,
  );
  const permissionCount = countLabel(session.user.permissions.length, [
    "действие",
    "действия",
    "действий",
  ]);
  return (
    <section className="mvp-page manager-profile-page">
      <div className="mvp-page-header">
        <div>
          <h2>{managerUi.titles.profile}</h2>
        </div>
      </div>

      <WorkspaceTabs
        label="Профиль"
        idPrefix="profile-views"
        value={view}
        onChange={(next) =>
          setView(
            next === "security" || next === "messengers" || next === "access"
              ? next
              : "profile",
          )
        }
        items={[
          { id: "profile", label: "Профиль" },
          { id: "access", label: "Доступ" },
          { id: "security", label: "Безопасность" },
          { id: "messengers", label: "Мессенджеры" },
        ]}
      />
      <article
        className="mvp-card"
        hidden={view !== "messengers"}
        role="tabpanel"
        id="profile-views-panel-messengers"
        aria-labelledby="profile-views-tab-messengers"
      >
        <BotLinkPanel token={session.token} compact />
      </article>
      <article
        className="mvp-card"
        hidden={view !== "profile"}
        role="tabpanel"
        id="profile-views-panel-profile"
        aria-labelledby="profile-views-tab-profile"
      >
        <div className="mvp-card-head">
          <div>
            <h3>{session.user.fullName}</h3>
          </div>
        </div>
        <div className="mvp-info-list">
          <div className="mvp-info-row">
            <span>{t.fields.email}</span>
            <strong>{session.user.email ?? "—"}</strong>
          </div>
          <div className="mvp-info-row">
            <span>{managerUi.phoneOptional}</span>
            <strong>{formatPhone(session.user.phone)}</strong>
          </div>
          <div className="mvp-info-row">
            <span>Роль</span>
            <strong>{roleNames[session.user.role] ?? session.user.role}</strong>
          </div>
          <div className="mvp-info-row">
            <span>Права</span>
            <strong>
              <Button
                variant="text"
                className="profile-access-link"
                type="button"
                onClick={() => setView("access")}
              >
                {permissionCount}
              </Button>
            </strong>
          </div>
          <div className="mvp-info-row">
            <span>Объект</span>
            <strong>
              {session.user.propertyId
                ? overview.properties.find(
                    (p) => p.id === session.user.propertyId,
                  )?.name
                : "Все объекты"}
            </strong>
          </div>
        </div>
        <Button
          variant="secondary"
          className="secondary-button profile-logout"
          onClick={handleLogout}
          type="button"
        >
          {t.topbar.logout}
        </Button>
      </article>

      <article
        className="mvp-card"
        hidden={view !== "access"}
        role="tabpanel"
        id="profile-views-panel-access"
        aria-labelledby="profile-views-tab-access"
      >
        <h3>Что вам доступно · {permissionCount}</h3>
        <p className="profile-card-hint">
          Права зависят от роли. Если чего-то не хватает, обратитесь к
          администратору.
        </p>
        <ul className="profile-permissions-list">
          {session.user.permissions.map((permission) => (
            <li key={permission}>
              {permissionLabels[permission as Permission]}
            </li>
          ))}
        </ul>
      </article>

      <article
        className="mvp-card"
        hidden={view !== "security"}
        role="tabpanel"
        id="profile-views-panel-security"
        aria-labelledby="profile-views-tab-security"
      >
        <div className="mvp-card-head">
          <div>
            <h3>
              {session.user.totpEnabled
                ? managerUi.totpEnabled
                : managerUi.totpDisabled}
            </h3>
            <p className="profile-card-hint">
              {session.user.totpEnabled
                ? "При входе, кроме пароля, нужен код из приложения-аутентификатора."
                : "Защита входа кодом из приложения-аутентификатора. Чтобы подключить, введите текущий пароль."}
            </p>
          </div>
        </div>

        <SessionManager />
        {!session.user.totpEnabled && !totpSetup ? (
          <form
            className="auth-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleTotpSetup(setupPassword);
              setSetupPassword("");
            }}
          >
            <label>
              <span>Текущий пароль</span>
              <Input
                type="password"
                autoComplete="current-password"
                required
                value={setupPassword}
                onChange={(event) => setSetupPassword(event.target.value)}
              />
            </label>
            <Button
              variant="primary"
              className="primary-button"
              disabled={busyAction === "totp-setup"}
              type="submit"
            >
              {managerUi.totpSetup}
            </Button>
          </form>
        ) : null}

        {!session.user.totpEnabled && totpSetup ? (
          <form className="auth-form" onSubmit={handleTotpConfirm}>
            <p className="auth-inline-copy">{managerUi.totpConfirmHint}</p>
            <label>
              <span>{managerUi.totpSecret}</span>
              <Input readOnly value={totpSetup.secret} />
            </label>
            <label>
              <span>Код из приложения-аутентификатора</span>
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                name="code"
                onChange={(event) =>
                  setTotpSetup((current) =>
                    current
                      ? { ...current, code: event.target.value }
                      : current,
                  )
                }
                value={totpSetup.code}
              />
            </label>
            <Button
              variant="primary"
              className="primary-button"
              disabled={busyAction === "totp-confirm"}
              type="submit"
            >
              {managerUi.confirm}
            </Button>
          </form>
        ) : null}

        {session.user.totpEnabled && session.user.role !== "admin" ? (
          <form className="auth-form" onSubmit={handleTotpDisable}>
            <p className="auth-inline-copy">{managerUi.totpDisableHint}</p>
            <label>
              <span>Текущий пароль</span>
              <Input
                name="password"
                onChange={(event) =>
                  setTotpSetup((current) => ({
                    secret: current?.secret ?? "",
                    otpauthUrl: current?.otpauthUrl ?? "",
                    code: current?.code ?? "",
                    password: event.target.value,
                  }))
                }
                type="password"
                autoComplete="current-password"
                value={totpSetup?.password ?? ""}
              />
            </label>
            <label>
              <span>Код из приложения-аутентификатора</span>
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                name="code"
                onChange={(event) =>
                  setTotpSetup((current) => ({
                    secret: current?.secret ?? "",
                    otpauthUrl: current?.otpauthUrl ?? "",
                    password: current?.password ?? "",
                    code: event.target.value,
                  }))
                }
                value={totpSetup?.code ?? ""}
              />
            </label>
            <Button
              variant="secondary"
              className="secondary-button"
              disabled={busyAction === "totp-disable"}
              type="submit"
            >
              {managerUi.totpDisable}
            </Button>
          </form>
        ) : null}
      </article>
    </section>
  );
}
