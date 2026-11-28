import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Dismissal owns its exit; route changes and successful submissions unmount immediately. */
export function usePanelMotion(
  open: boolean,
  placement: "side" | "bottom",
  layer: RefObject<HTMLDivElement | null>,
  panel: RefObject<HTMLElement | null>,
  onDismiss: () => void,
) {
  const [present, setPresent] = useState(open);
  const [closing, setClosing] = useState(false);
  const current = useRef({ open, placement, onDismiss });
  current.current = { open, placement, onDismiss };
  const active = useRef<Animation[]>([]);
  const finishRef = useRef<(() => void) | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const mounted = useRef(true);
  const closingRef = useRef(false);

  const cancel = () => {
    window.clearTimeout(timer.current);
    finishRef.current = null;
    for (const animation of active.current) animation.cancel();
    active.current = [];
  };
  const transition = (enter: boolean, dismiss = false) => {
    const surface = panel.current,
      backdrop = layer.current;
    if (!surface || !backdrop) return;
    const interrupted = active.current.length > 0;
    const transform = getComputedStyle(surface).transform;
    const opacity = getComputedStyle(backdrop).opacity;
    cancel();
    closingRef.current = !enter;
    setClosing(!enter);
    const finish = () => {
      if (finishRef.current !== finish || !mounted.current) return;
      finishRef.current = null;
      window.clearTimeout(timer.current);
      if (!enter) {
        closingRef.current = false;
        setClosing(false);
        if (!current.current.open) setPresent(false);
        else if (dismiss) current.current.onDismiss();
      }
      for (const animation of active.current) animation.cancel();
      active.current = [];
    };
    finishRef.current = finish;
    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.visibilityState === "hidden" ||
      typeof surface.animate !== "function"
    ) {
      finish();
      return;
    }
    const offset =
      current.current.placement === "bottom"
        ? "translateY(32px)"
        : "translateX(32px)";
    const duration = enter ? 240 : 160;
    const options: KeyframeAnimationOptions = {
      duration,
      easing: enter
        ? "cubic-bezier(0.16, 1, 0.3, 1)"
        : "cubic-bezier(0.4, 0, 1, 1)",
      fill: "both",
    };
    active.current = [
      surface.animate(
        [
          { transform: enter && !interrupted ? offset : transform },
          { transform: enter ? "translate(0, 0)" : offset },
        ],
        options,
      ),
      backdrop.animate(
        [
          { opacity: enter && !interrupted ? 0 : opacity },
          { opacity: enter ? 1 : 0 },
        ],
        options,
      ),
    ];
    void Promise.all(
      active.current.map((animation) => animation.finished),
    ).then(finish, () => undefined);
    // Completion remains bounded when a WebView stops delivering animation frames.
    timer.current = window.setTimeout(finish, duration + 80);
  };
  const transitionRef = useRef(transition);
  transitionRef.current = transition;
  useLayoutEffect(() => {
    if (open) setPresent(true);
    transitionRef.current(open);
  }, [open, placement]);
  useLayoutEffect(() => {
    mounted.current = true;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const finish = () => {
      if (preference.matches || document.visibilityState === "hidden")
        finishRef.current?.();
    };
    preference.addEventListener("change", finish);
    document.addEventListener("visibilitychange", finish);
    return () => {
      mounted.current = false;
      cancel();
      preference.removeEventListener("change", finish);
      document.removeEventListener("visibilitychange", finish);
    };
  }, []);
  return {
    present: open || present,
    closing,
    dismiss: () => {
      if (!closingRef.current) transitionRef.current(false, true);
    },
  };
}
