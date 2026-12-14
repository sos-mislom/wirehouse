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
    const workspace = element.closest<HTMLElement>(".workspace-main,.mvp-main");
    const previousFeedbackTop = workspace?.style.getPropertyValue(
      "--status-feedback-top",
    );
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
      const conversation = element.querySelector(".conversation-body");
      if (workspace && conversation) {
        const top = `${Math.ceil(conversation.getBoundingClientRect().top + 4)}px`;
        if (workspace.style.getPropertyValue("--status-feedback-top") !== top)
          workspace.style.setProperty("--status-feedback-top", top);
        // Anchored to the conversation; elsewhere feedback sits in a corner.
        workspace.dataset.feedbackAnchored = "";
      }
    };
    const observer = new ResizeObserver(measure);
    if (element.parentElement) observer.observe(element.parentElement);
    // Feedback is outside this working pane. Its insertion or wrapping moves
    // the pane without resizing its parent or the viewport (notably after a
    // comment is sent). Observe only those sibling layout blocks, not messages.
    const siblings = new Set<Element>();
    const observeFeedback = () => {
      for (const sibling of siblings) {
        if (sibling.parentElement !== workspace) {
          observer.unobserve(sibling);
          siblings.delete(sibling);
        }
      }
      for (const sibling of Array.from(workspace?.children ?? [])) {
        if (!sibling.contains(element) && !siblings.has(sibling)) {
          siblings.add(sibling);
          observer.observe(sibling);
        }
      }
      measure();
    };
    const feedback = workspace ? new MutationObserver(observeFeedback) : null;
    feedback?.observe(workspace!, { childList: true });
    observeFeedback();
    document
      .querySelectorAll(".mobile-primary-nav,.mobile-app-bar")
      .forEach((item) => observer.observe(item));
    measure();
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      feedback?.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("scroll", measure);
      element.style.removeProperty("--viewport-space");
      if (previousFeedbackTop)
        workspace?.style.setProperty(
          "--status-feedback-top",
          previousFeedbackTop,
        );
      else {
        workspace?.style.removeProperty("--status-feedback-top");
        if (workspace) delete workspace.dataset.feedbackAnchored;
      }
    };
  }, [reference, active]);
}
