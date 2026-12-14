import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { SidePanel } from "./SidePanel";
import "./workspace.css";
import "./mobile-workspace-tabs.css";
export type WorkspaceTab = {
  id: string;
  label: string;
  mobileLabel?: string;
  count?: number;
  disabled?: boolean;
};
export function WorkspaceTabs({
  label,
  items,
  value,
  onChange,
  idPrefix,
  className = "",
  mobilePrimary,
  mobileScroll = false,
}: {
  label: string;
  items: readonly WorkspaceTab[];
  value: string;
  onChange: (id: string) => void;
  idPrefix?: string;
  className?: string;
  mobilePrimary?: readonly string[];
  /** On phones keep every tab in one scrolling row instead of «…». */
  mobileScroll?: boolean;
}) {
  const generatedId = useId();
  const prefix = idPrefix ?? generatedId;
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const enabled = items.filter((item) => !item.disabled);
  const current = enabled.some((item) => item.id === value)
    ? value
    : enabled[0]?.id;
  const bar = useRef<HTMLDivElement>(null);
  const [mobile, setMobile] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 760px)").matches,
  );
  const [moreOpen, setMoreOpen] = useState(false);
  const focusSelection = useRef(false);
  const scroll = mobile && mobileScroll && items.length > 3;
  const compact = mobile && items.length > 3 && !mobileScroll;
  const [overflow, setOverflow] = useState<string[]>([]);
  const primaryIds = [
    ...new Set(mobilePrimary ?? items.slice(0, 3).map((item) => item.id)),
  ]
    .filter((id) => items.some((item) => item.id === id))
    .slice(0, 3);
  const primary = primaryIds.map((id) => items.find((item) => item.id === id)!);
  const secondary = items.filter((item) => !primaryIds.includes(item.id));
  const selectedSecondary = secondary.find((item) => item.id === current);
  const visible = compact
    ? [...primary, ...(selectedSecondary ? [selectedSecondary] : [])]
    : items;
  const inChooser = (id: string) => compact && id !== current && overflow.includes(id);
  const keyboardItems = visible.filter((item) => !item.disabled && !inChooser(item.id));
  const choices = items.filter((item) => !primaryIds.includes(item.id) || inChooser(item.id));
  // Measure the actual labels, including counters and the selected tab's icon.
  // Off-row buttons stay measurable so a wider viewport can restore them.
  const rowKey = JSON.stringify(visible.map((item) => item.id));
  useLayoutEffect(() => {
    const list = bar.current;
    if (!list || !compact) return;
    const fit = () => {
      if (!list.clientWidth) return;
      const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
      let available = list.clientWidth + gap;
      const hidden: string[] = [];
      const ordered = [...visible].sort((a, b) => Number(b.id === current) - Number(a.id === current));
      for (const item of ordered) {
        const button = buttons.current.get(item.id);
        if (!button) continue;
        const width = button.getBoundingClientRect().width + gap;
        if (item.id === current || width <= available + 0.5) available -= width;
        else hidden.push(item.id);
      }
      setOverflow((prev) => prev.length === hidden.length && prev.every((id, i) => id === hidden[i]) ? prev : hidden);
    };
    fit();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(fit);
    observer.observe(list);
    for (const button of buttons.current.values()) observer.observe(button);
    return () => observer.disconnect();
  }, [compact, current, rowKey]);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 760px)");
    const update = () => setMobile(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!compact && moreOpen) {
      focusSelection.current = true;
      setMoreOpen(false);
    }
  }, [compact, moreOpen]);
  useEffect(() => {
    if (moreOpen || !focusSelection.current) return;
    focusSelection.current = false;
    const frame = requestAnimationFrame(() =>
      buttons.current.get(current ?? "")?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [moreOpen, current, compact]);
  // Keep the selected destination visible as the sheet closes, fonts load
  // and counts or the available width change. Never scroll the page itself.
  useEffect(() => {
    const list = bar.current;
    const tab = current ? buttons.current.get(current) : undefined;
    if (!list || compact) return;
    const updateEdges = () => {
      list.toggleAttribute("data-more-start", list.scrollLeft > 2);
      list.toggleAttribute("data-more-end", list.scrollLeft + list.clientWidth < list.scrollWidth - 2);
    };
    const reveal = () => {
      if (tab && list.scrollWidth > list.clientWidth) {
        const box = list.getBoundingClientRect();
        const own = tab.getBoundingClientRect();
        const gap = Math.min(24, Math.max(0, (box.width - own.width) / 2));
        if (own.left < box.left + gap) list.scrollLeft -= box.left + gap - own.left;
        else if (own.right > box.right - gap) list.scrollLeft += own.right - box.right + gap;
      }
      updateEdges();
    };
    reveal();
    list.addEventListener("scroll", updateEdges, { passive: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(reveal) : null;
    observer?.observe(list);
    for (const button of buttons.current.values()) observer?.observe(button);
    return () => {
      list.removeEventListener("scroll", updateEdges);
      observer?.disconnect();
    };
  }, [mobile, compact, current, items.length]);
  const moreIcon = (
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
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </svg>
  );
  const accessibleLabel = (item: WorkspaceTab) =>
    item.mobileLabel && item.mobileLabel !== item.label
      ? `${item.mobileLabel}: ${item.label}`
      : item.label;
  const list = (
    <div
      ref={bar}
      className={`ui-workspace-tabs${mobile && !compact ? " ui-workspace-tabs--scroll" : ""} ${className}`}
      role="tablist"
      aria-label={label}
    >
      {visible.map((item) => (
        <button
          key={item.id}
          ref={(node) => {
            if (node) buttons.current.set(item.id, node);
            else buttons.current.delete(item.id);
          }}
          type="button"
          role="tab"
          id={`${prefix}-tab-${item.id}`}
          aria-controls={idPrefix ? `${prefix}-panel-${item.id}` : undefined}
          aria-selected={item.id === current}
          aria-hidden={inChooser(item.id) || undefined}
          disabled={item.disabled}
          tabIndex={item.id === current ? 0 : -1}
          className={`ui-workspace-tab${compact && selectedSecondary?.id === item.id ? " ui-workspace-tab--more" : ""}`}
          aria-label={
            compact && selectedSecondary?.id === item.id
              ? `Ещё: ${accessibleLabel(item)}`
              : (compact || scroll) && item.mobileLabel
                ? accessibleLabel(item)
                : undefined
          }
          title={compact || scroll ? item.label : undefined}
          aria-haspopup={
            compact && selectedSecondary?.id === item.id ? "dialog" : undefined
          }
          aria-expanded={
            compact && selectedSecondary?.id === item.id ? moreOpen : undefined
          }
          onClick={() =>
            compact && selectedSecondary?.id === item.id
              ? setMoreOpen(true)
              : onChange(item.id)
          }
          onKeyDown={(event) => {
            const index = keyboardItems.findIndex(
              (candidate) => candidate.id === item.id,
            );
            const nextIndex =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? keyboardItems.length - 1
                  : event.key === "ArrowRight"
                    ? (index + 1) % keyboardItems.length
                    : event.key === "ArrowLeft"
                      ? (index + keyboardItems.length - 1) %
                        keyboardItems.length
                      : -1;
            if (nextIndex < 0) return;
            event.preventDefault();
            const next = keyboardItems[nextIndex];
            onChange(next.id);
            buttons.current.get(next.id)?.focus({ preventScroll: true });
          }}
        >
          {compact && selectedSecondary?.id === item.id && moreIcon}
          <span className="ui-workspace-tab__label">
            {compact || scroll ? (item.mobileLabel ?? item.label) : item.label}
          </span>
          {item.count !== undefined && (
            <span className="ui-workspace-tab__count">{item.count}</span>
          )}
        </button>
      ))}
    </div>
  );
  if (!compact) return list;
  return (
    <div className="ui-workspace-tabs-mobile">
      {list}
      {!selectedSecondary && (
        <button
          type="button"
          className="ui-workspace-tabs-more"
          aria-label="Ещё"
          title="Ещё"
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(true)}
        >
          {moreIcon}
        </button>
      )}
      {secondary
        .filter((item) => item.id !== selectedSecondary?.id)
        .map((item) => (
          <span hidden key={item.id} id={`${prefix}-tab-${item.id}`}>
            {item.label}
          </span>
        ))}
      {moreOpen && (
        <SidePanel
          title={label}
          placement="bottom"
          onClose={() => setMoreOpen(false)}
        >
          <div className="ui-workspace-tabs-choices">
            {choices.map((item) => (
              <button
                type="button"
                key={item.id}
                disabled={item.disabled}
                aria-current={item.id === current ? "page" : undefined}
                onClick={() => {
                  focusSelection.current = true;
                  onChange(item.id);
                  setMoreOpen(false);
                }}
              >
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span className="ui-workspace-tab__count">{item.count}</span>
                )}
                {item.id === current && (
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    aria-hidden="true"
                  >
                    <path d="m5 12 4 4L19 6" />
                  </svg>
                )}
              </button>
            ))}
          </div>
        </SidePanel>
      )}
    </div>
  );
}
