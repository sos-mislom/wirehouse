type Popup = Pick<Window, "closed" | "close" | "location" | "document" | "opener">;
type Environment = { native: boolean; popup: () => Popup | null; navigate: (url: string) => void };
export function validatedMessengerLink(channel: string, input: string) {
  let url: URL;
  try { url = new URL(input); } catch { throw new Error("Не удалось открыть мессенджер"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash)
    throw new Error("Не удалось открыть мессенджер");
  const payload = /^wh_[A-F0-9]{24}$/;
  const valid = channel === "telegram"
    ? url.hostname === "t.me" && /^\/[A-Za-z0-9_]{5,32}$/.test(url.pathname) && /bot$/i.test(url.pathname) && payload.test(url.searchParams.get("start") ?? "") && [...url.searchParams.keys()].join() === "start"
    : channel === "vk" && url.hostname === "vk.me" && /^\/club[1-9][0-9]*$/.test(url.pathname) && payload.test(url.searchParams.get("ref") ?? "") && url.searchParams.get("ref_source") === "wirehouse" && [...url.searchParams.keys()].sort().join() === "ref,ref_source";
  if (!valid) throw new Error("Не удалось открыть мессенджер");
  return url.href;
}

// Reserve a browser window in the click gesture, before the authenticated POST.
// Native top-level links are handed to ACTION_VIEW/UIApplication by Capacitor's
// existing navigation delegate; no third-party page enters the app WebView.
export function prepareMessengerLink(channel: string, supplied?: Environment) {
  const env = supplied ?? {
    native: (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() === true,
    popup: () => window.open("about:blank", "_blank"),
    navigate: (url: string) => window.location.assign(url),
  };
  let popup: Popup | null = null, handedOff = false;
  if (!env.native) {
    popup = env.popup();
    if (popup) {
      try {
        popup.opener = null;
        popup.document.title = channel === "vk" ? "VK" : "Telegram";
        if (popup.document.body) popup.document.body.textContent = channel === "vk" ? "Открываем VK…" : "Открываем Telegram…";
        const referrer = popup.document.createElement("meta");
        referrer.name = "referrer"; referrer.content = "no-referrer"; popup.document.head.append(referrer);
      } catch { popup.close(); popup = null; }
    }
  }
  return {
    open(input: string) {
      const url = validatedMessengerLink(channel, input);
      if (env.native) { env.navigate(url); handedOff = true; return true; }
      if (popup && !popup.closed) { popup.location.replace(url); handedOff = true; return true; }
      return false;
    },
    cancel() { if (!handedOff && popup && !popup.closed) popup.close(); },
  };
}
