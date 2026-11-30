/** Read UTF-8 RFC 5987 names before the legacy filename fallback. */
export function contentDispositionFileName(value: string | null, fallback: string): string {
  const header = value ?? "";
  const extended = header.match(/(?:^|;)\s*filename\*\s*=\s*(?:"([^"]*)"|([^;]*))/i);
  const encoded = (extended?.[1] ?? extended?.[2] ?? "").trim().match(/^UTF-8'[^']*'(.*)$/i)?.[1];
  if (encoded) {
    try {
      const name = decodeURIComponent(encoded);
      if (name) return name;
    } catch { /* A malformed extended name may still have a legacy fallback. */ }
  }
  const legacy = header.match(/(?:^|;)\s*filename\s*=\s*(?:"((?:\\.|[^"])*)"|([^;]*))/i);
  const name = (legacy?.[1] ?? legacy?.[2] ?? "").trim().replace(/\\(.)/g, "$1");
  if (!name) return fallback;
  try { return decodeURIComponent(name); } catch { return name; }
}
