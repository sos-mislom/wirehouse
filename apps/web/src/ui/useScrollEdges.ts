import { useCallback, useRef } from "react";

/**
 * Marks a horizontally scrolling strip with data-more-start / data-more-end
 * while content is hidden past that edge, so CSS can fade the edge and show
 * that the strip scrolls.
 */
export function useScrollEdges<T extends HTMLElement>() {
  const cleanup = useRef<(() => void) | null>(null);
  return useCallback((node: T | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!node) return;
    const update = () => {
      const max = node.scrollWidth - node.clientWidth;
      const start = node.scrollLeft > 1;
      const end = max - node.scrollLeft > 1;
      if (start) node.dataset.moreStart = "";
      else delete node.dataset.moreStart;
      if (end) node.dataset.moreEnd = "";
      else delete node.dataset.moreEnd;
    };
    update();
    node.addEventListener("scroll", update, { passive: true });
    const resize =
      typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    resize?.observe(node);
    cleanup.current = () => {
      node.removeEventListener("scroll", update);
      resize?.disconnect();
    };
  }, []);
}
