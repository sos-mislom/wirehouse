import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Button, IconButton } from "./index";
import {
  focusTopPanel,
  isTopPanelLayer,
  registerPanelLayer,
} from "./panel-stack";
import "./workspace.css";
import "./side-panel-placement.css";
import { usePanelMotion } from "./panel-motion";
const PanelDepth = createContext(0);
const PanelPlacement = createContext<"side" | "bottom">("side");
export const SidePanelPlacementProvider = PanelPlacement.Provider;
export function SidePanel({
  title,
  description,
  children,
  footer,
  chrome,
  headerActions,
  onClose,
  open = true,
  busy = false,
  dirty = false,
  placement: suppliedPlacement,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  chrome?: ReactNode;
  headerActions?: ReactNode;
  onClose: () => void;
  open?: boolean;
  busy?: boolean;
  dirty?: boolean;
  placement?: "side" | "bottom";
}) {
  const id = useId();
  const depth = useContext(PanelDepth);
  const inheritedPlacement = useContext(PanelPlacement);
  const placement = suppliedPlacement ?? inheritedPlacement;
  const panel = useRef<HTMLElement>(null),
    overlay = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose),
    busyRef = useRef(busy),
    dirtyRef = useRef(dirty),
    confirmRef = useRef(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const resumeButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  closeRef.current = onClose;
  busyRef.current = busy;
  dirtyRef.current = dirty;
  confirmRef.current = confirmClose;
  const motion = usePanelMotion(open, placement, overlay, panel, () =>
    closeRef.current(),
  );
  const requestClose = () => {
    if (busyRef.current || motion.closing) return;
    if (dirtyRef.current) {
      if (!confirmRef.current) returnFocus.current = document.activeElement as HTMLElement | null;
      setConfirmClose(true);
    }
    else motion.dismiss();
  };
  useEffect(() => {
    if (confirmClose) {
      resumeButton.current?.focus({ preventScroll: true });
    } else if (returnFocus.current) {
      if (panel.current?.contains(returnFocus.current)) returnFocus.current.focus({ preventScroll: true });
      returnFocus.current = null;
    }
  }, [confirmClose]);
  const requestRef = useRef(requestClose);
  requestRef.current = requestClose;
  const closingRef = useRef(motion.closing);
  closingRef.current = motion.closing;
  useEffect(() => {
    if (!motion.present) return;
    setConfirmClose(false);
    const previousFocus = document.activeElement as HTMLElement | null;
    const layer = overlay.current;
    if (!layer) return;
    const unregister = registerPanelLayer(layer, depth);
    if (isTopPanelLayer(layer)) focusTopPanel();
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopPanelLayer(layer)) return;
      if (closingRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (confirmRef.current) setConfirmClose(false);
        else requestRef.current();
      }
      if (event.key !== "Tab") return;
      const items = Array.from(
        overlay.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),a[href],input:not(:disabled):not([type="hidden"]),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]',
        ) ?? [],
      ).filter(
        (element) =>
          element.getClientRects().length > 0 &&
          !element.closest("[hidden],[inert]"),
      );
      const first = items[0],
        last = items[items.length - 1];
      if (!first) {
        event.preventDefault();
        return;
      }
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement?.hasAttribute("data-panel-title"))
      ) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const wasTop = unregister();
      if (!wasTop) return;
      if (previousFocus?.isConnected && !previousFocus.closest("[inert]"))
        previousFocus.focus({ preventScroll: true });
      else focusTopPanel();
    };
  }, [motion.present, depth]);
  if (!motion.present) return null;
  return createPortal(
    <PanelDepth.Provider value={depth + 1}>
      <div
        className="ui-side-panel-layer"
        ref={overlay}
        data-ui-side-panel=""
        data-panel-placement={placement}
        data-panel-state={motion.closing ? "closing" : "open"}
        role={chrome ? "dialog" : undefined}
        aria-modal={chrome ? true : undefined}
        aria-labelledby={chrome ? `${id}-title` : undefined}
        aria-describedby={
          chrome && description ? `${id}-description` : undefined
        }
        style={{ "--ui-panel-depth": depth } as CSSProperties}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) requestClose();
        }}
        onClickCapture={(event) => {
          if (motion.closing) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onSubmitCapture={(event) => {
          if (motion.closing) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {chrome && <div className="ui-side-panel__chrome">{chrome}</div>}
        <section
          className="ui-side-panel"
          ref={panel}
          role={chrome ? undefined : "dialog"}
          aria-modal={chrome ? undefined : true}
          aria-labelledby={chrome ? undefined : `${id}-title`}
          aria-describedby={
            !chrome && description ? `${id}-description` : undefined
          }
        >
          <header className={`ui-side-panel__header${headerActions ? " ui-side-panel__header--actions" : ""}`} inert={confirmClose}>
            <div>
              <h2 id={`${id}-title`} tabIndex={-1} data-panel-title="">
                {title}
              </h2>
              {description && <p id={`${id}-description`}>{description}</p>}
            </div>
            <div className="ui-side-panel__header-actions">
            {headerActions}
            <IconButton
              label="Закрыть панель"
              disabled={busy}
              onClick={requestClose}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
                focusable="false"
              >
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </IconButton>
            </div>
          </header>
          {confirmClose && (
            <div className="ui-side-panel__confirm" role="alert">
              <p>Закрыть без сохранения изменений?</p>
              <div className="ui-actions">
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={motion.dismiss}
                >
                  Закрыть без сохранения
                </Button>
                <Button ref={resumeButton} onClick={() => setConfirmClose(false)}>
                  Продолжить редактирование
                </Button>
              </div>
            </div>
          )}
          <div className="ui-side-panel__body" inert={confirmClose}>{children}</div>
          {footer && (
            <footer className="ui-side-panel__footer" inert={confirmClose}>{footer}</footer>
          )}
        </section>
      </div>
    </PanelDepth.Provider>,
    document.body,
  );
}
