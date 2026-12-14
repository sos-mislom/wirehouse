import { useEffect } from "react";

/**
 * On touch screens the on-screen keyboard can cover the field being typed
 * into (and the submit button below it). When a field gains focus, or the
 * visible viewport shrinks because the keyboard opened, scroll that field
 * to the middle of what is still visible.
 */
export function useKeepFocusedFieldVisible(enabled = true) {
  useEffect(() => {
    if (!enabled || !window.matchMedia?.("(pointer: coarse)").matches) return;
    const reveal = () => {
      const field = document.activeElement;
      if (!(field instanceof HTMLElement) || !field.matches("input, select, textarea")) return;
      field.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    let timer = 0;
    // Wait for the keyboard to finish opening before measuring.
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reveal, 250);
    };
    document.addEventListener("focusin", later);
    window.visualViewport?.addEventListener("resize", later);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", later);
      window.visualViewport?.removeEventListener("resize", later);
    };
  }, [enabled]);
}
