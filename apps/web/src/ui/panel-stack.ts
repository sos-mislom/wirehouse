// Portals are siblings in document.body, including panels nested in React.
// One coordinator owns inert and scroll locking so a child's cleanup cannot
// unlock the page or leave its parent inaccessible.
const layers = new Map<HTMLElement, number>();
const originalInert = new Map<HTMLElement, boolean>();
let bodyStyles: { overflow: string; paddingRight: string } | null = null;
let activeLayer: HTMLElement | null = null;

function topLayer() {
  const nodes = Array.from(
    document.querySelectorAll<HTMLElement>("[data-ui-side-panel]"),
  ).filter((node) => layers.has(node));
  return nodes.reduce<HTMLElement | null>((top, node) => {
    if (!top || (layers.get(node) ?? 0) >= (layers.get(top) ?? 0)) return node;
    return top;
  }, null);
}

function synchronize() {
  const top = topLayer();
  // React removes portal nodes before passive effect cleanup. Remember the
  // active layer until it unregisters so its trigger can still regain focus.
  if (top || layers.size === 0) activeLayer = top;
  if (!top) {
    for (const [node, inert] of originalInert) node.inert = inert;
    originalInert.clear();
    if (bodyStyles) {
      document.body.style.overflow = bodyStyles.overflow;
      document.body.style.paddingRight = bodyStyles.paddingRight;
      bodyStyles = null;
    }
    return;
  }
  for (const node of Array.from(document.body.children)) {
    if (!(node instanceof HTMLElement)) continue;
    if (!originalInert.has(node)) originalInert.set(node, node.inert);
    node.inert = node !== top && !node.contains(top);
  }
}

export function isTopPanelLayer(node: HTMLElement | null) {
  return Boolean(node && node === topLayer());
}

export function registerPanelLayer(node: HTMLElement, depth: number) {
  if (!bodyStyles) {
    bodyStyles = {
      overflow: document.body.style.overflow,
      paddingRight: document.body.style.paddingRight,
    };
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbar > 0) document.body.style.paddingRight = `${scrollbar}px`;
  }
  layers.set(node, depth);
  synchronize();
  return () => {
    const wasTop = activeLayer === node;
    layers.delete(node);
    synchronize();
    return wasTop;
  };
}

export function focusTopPanel() {
  topLayer()
    ?.querySelector<HTMLElement>("[data-panel-title]")
    ?.focus({ preventScroll: true });
}
