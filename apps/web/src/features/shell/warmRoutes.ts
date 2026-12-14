// Only fetch UI modules. Do not mount screens, subscribe to live data or
// queue API requests for a section the user hasn't visited.
export function warmRoutes(groups: Array<Array<() => Promise<unknown>>>) {
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  const skip = () => document.hidden || !navigator.onLine || connection?.saveData ||
    ["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "");
  let stopped = false;
  let timer: number | undefined;
  let idle: number | undefined;
  function schedule(index: number) {
    if (stopped || index >= groups.length || skip()) return;
    timer = window.setTimeout(() => {
      const run = () => {
        if (stopped || skip()) return;
        void Promise.allSettled(groups[index].map(load => load())).then(() => schedule(index + 1));
      };
      if (window.requestIdleCallback) idle = window.requestIdleCallback(run);
      else run();
    }, index === 0 ? 180 : 420);
  }
  schedule(0);
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
  };
}
