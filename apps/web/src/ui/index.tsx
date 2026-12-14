import {
  forwardRef,
  useId,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import "./ui.css";
import { READ_OFFLINE_MESSAGE } from "../api/read-errors";
import { serverConnection } from "../platform/server-connection";
import "./form-layout.css";
export { Checkbox } from "./Checkbox";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "text" | "plain";
  busy?: boolean;
};
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = "secondary",
      busy = false,
      disabled,
      children,
      className = "",
      type = "button",
      ...props
    },
    ref,
  ) {
    return (
      <button
        {...props}
        ref={ref}
        type={type}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        className={`ui-button ui-button--${variant} ${className}`}
      >
        {children}
      </button>
    );
  },
);
type IconButtonProps = Omit<ButtonProps, "aria-label" | "title"> & {
  label: string;
  title?: string;
  children: ReactNode;
};
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  function IconButton(
    { label, title, variant = "text", className = "", children, ...props },
    ref,
  ) {
    return (
      <Button
        {...props}
        ref={ref}
        variant={variant}
        aria-label={label}
        title={title ?? label}
        className={`ui-icon-button ${className}`}
      >
        <span className="ui-icon-button__icon" aria-hidden="true">
          {children}
        </span>
      </Button>
    );
  },
);
/** A page's main action: icon and text on desktop, icon only where the
 * header is compact. The accessible name always matches the visible text. */
export const PageAction = forwardRef<
  HTMLButtonElement,
  Omit<ButtonProps, "aria-label" | "title"> & { label: string; icon: ReactNode }
>(function PageAction({ label, icon, className = "", ...props }, ref) {
  return (
    <Button
      {...props}
      ref={ref}
      aria-label={label}
      title={label}
      className={`ui-page-action ${className}`}
    >
      <span className="ui-page-action__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="ui-page-action__text">{label}</span>
    </Button>
  );
});
export const Input = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement>
>(function Input({ className = "", type = "text", ...props }, ref) {
  const control = [
    "checkbox",
    "radio",
    "hidden",
    "file",
    "range",
    "color",
  ].includes(type)
    ? `ui-input--${type}`
    : "ui-control";
  return (
    <input
      {...props}
      ref={ref}
      type={type}
      className={`${control} ${className}`}
    />
  );
});
export const Select = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement>
>(function Select({ className = "", ...props }, ref) {
  return (
    <select
      {...props}
      ref={ref}
      className={`ui-control ui-select ${className}`}
    />
  );
});
export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function Textarea({ className = "", ...props }, ref) {
  return (
    <textarea
      {...props}
      ref={ref}
      className={`ui-control ui-textarea ${className}`}
    />
  );
});
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: (props: {
    id: string;
    "aria-describedby"?: string;
    "aria-invalid"?: true;
  }) => ReactNode;
}) {
  const id = useId();
  const description = error || hint;
  return (
    <div className="ui-field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        "aria-describedby": description ? `${id}-hint` : undefined,
        "aria-invalid": error ? true : undefined,
      })}
      {description && (
        <small
          id={`${id}-hint`}
          className={error ? "ui-field-error" : "ui-field-hint"}
        >
          {description}
        </small>
      )}
    </div>
  );
}
type MessageProps = {
  message: string;
  className: string;
  role: "alert" | "status";
  onDismiss?: () => void;
};

function VisibleMessage({ message, className, role, onDismiss }: MessageProps) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  // The request id helps support, not the person reading the message: keep it
  // out of the sentence and behind a small "Для поддержки" disclosure.
  const [text, reference] = message.split("\nКод обращения: ");
  return (
    <div className={`${className} ui-message`}>
      <span role={role}>
        {text}
        {reference && (
          <details className="ui-message__reference">
            <summary>Для поддержки</summary>
            <small>Код обращения: {reference}</small>
          </details>
        )}
      </span>
      <IconButton
        className="ui-message__close"
        label={document.documentElement.lang === "en" ? "Dismiss message" : "Закрыть сообщение"}
        onClick={() => {
          setDismissed(true);
          onDismiss?.();
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="m4 4 8 8m0-8-8 8" />
        </svg>
      </IconButton>
    </div>
  );
}

export function DismissibleMessage(props: MessageProps) {
  const connection = useSyncExternalStore(
    serverConnection.subscribe,
    serverConnection.get,
  );
  // One «Нет связи» notice explains the outage. A whole-page banner adds
  // nothing to it; a block that stayed empty says quietly why.
  if (props.message?.includes(READ_OFFLINE_MESSAGE) && connection === "offline")
    return props.className.split(" ").includes("banner") ? null : (
      <p className="ui-offline-pending" role="status">
        Загрузится, когда появится связь.
      </p>
    );
  return props.message ? <VisibleMessage key={props.message} {...props} /> : null;
}

export function Alert({
  tone = "error",
  children,
}: {
  tone?: "error" | "success" | "info";
  children: string;
}) {
  return <DismissibleMessage message={children} className={`ui-alert ui-alert--${tone}`} role={tone === "error" ? "alert" : "status"} />;
}
export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "success" | "warning" | "danger" | "info";
  children: ReactNode;
}) {
  return <span className={`ui-badge ui-badge--${tone}`}>{children}</span>;
}
export function PageHeader({
  title,
  actions,
}: {
  title: string;
  actions?: ReactNode;
}) {
  return (
    <header className="ui-page-header">
      <h2>{title}</h2>
      {actions && <div className="ui-actions">{actions}</div>}
    </header>
  );
}
export function Card({
  className = "",
  ...props
}: HTMLAttributes<HTMLElement>) {
  return <article {...props} className={`ui-card ${className}`} />;
}
export function EmptyState({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="ui-empty">
      <p>{title}</p>
      {children}
    </div>
  );
}
