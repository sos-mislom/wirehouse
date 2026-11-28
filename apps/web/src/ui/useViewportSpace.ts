import { useLayoutEffect, type RefObject } from "react";
import "./viewport-workspace.css";

/** Fit one working pane between its actual header and the visible navigation. */
export function useViewportSpace(
  reference: RefObject<HTMLElement | null>,
  active = true,
) {
  useLayoutEffect(() => {
    const element = reference.current;
    if (!active || !element) return;
    window.scrollTo({ top: 0, behavior: "instant" });
    const measure = () => {
      const viewport = window.visualViewport;
      let bottom =
        (viewport?.height ?? innerHeight) + (viewport?.offsetTop ?? 0);
      for (const navigation of Array.from(
        document.querySelectorAll(".mobile-primary-nav"),
      )) {
        const box = navigation.getBoundingClientRect();
        if (box.height > 0 && box.top > 0) bottom = Math.min(bottom, box.top);
      }
      const space = `${Math.max(160, Math.floor(bottom - element.getBoundingClientRect().top - 12))}px`;
      if (element.style.getPropertyValue("--viewport-space") !== space)
        element.style.setProperty("--viewport-space", space);
    };
    const observer = new ResizeObserver(measure);
    if (element.parentElement) observer.observe(element.parentElement);
    document
      .querySelectorAll(".mobile-primary-nav,.mobile-app-bar")
      .forEach((item) => observer.observe(item));
    measure();
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("scroll", measure);
      element.style.removeProperty("--viewport-space");
    };
  }, [reference, active]);
}
