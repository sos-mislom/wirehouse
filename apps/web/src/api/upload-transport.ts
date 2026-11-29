export type UploadProgress = { loaded: number; total: number };

// XHR exposes real request-body transfer events. A completed transfer still
// waits for the server's response; it never means the command was accepted.
export function uploadJson(
  url: string,
  init: RequestInit,
  onProgress: (progress: UploadProgress) => void,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (result: () => void) => {
      if (settled) return;
      settled = true;
      init.signal?.removeEventListener("abort", abort);
      try { result(); } catch (error) { reject(error); }
    };
    const abort = () => {
      xhr.abort();
      finish(() =>
        reject(
          init.signal?.reason ?? new DOMException("Aborted", "AbortError"),
        ),
      );
    };
    if (init.signal?.aborted) {
      abort();
      return;
    }
    xhr.open(init.method ?? "POST", url, true);
    xhr.withCredentials = init.credentials === "include";
    new Headers(init.headers).forEach((value, key) =>
      xhr.setRequestHeader(key, value),
    );
    xhr.upload.onprogress = (event) => {
      if (!settled && event.lengthComputable && event.total > 0)
        onProgress({
          loaded: Math.min(event.loaded, event.total),
          total: event.total,
        });
    };
    xhr.onerror = () =>
      finish(() => reject(new TypeError("Network request failed")));
    xhr.onabort = () =>
      finish(() =>
        reject(
          init.signal?.reason ?? new DOMException("Aborted", "AbortError"),
        ),
      );
    xhr.onload = () =>
      finish(() => {
        const headers = new Headers();
        for (const line of xhr
          .getAllResponseHeaders()
          .trim()
          .split(/[\r\n]+/)) {
          const colon = line.indexOf(":");
          if (colon > 0)
            headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
        }
        resolve(
          new Response(
            [204, 205, 304].includes(xhr.status) ? null : xhr.responseText,
            { status: xhr.status, statusText: xhr.statusText, headers },
          ),
        );
      });
    init.signal?.addEventListener("abort", abort, { once: true });
    try {
      xhr.send(init.body as string | undefined);
    } catch (error) {
      finish(() => reject(error));
    }
  });
}
