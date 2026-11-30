export async function zipText(blob: Blob, requested: string) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--)
    if (view.getUint32(end, true) === 0x06054b50) break;
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw new Error("Неверный формат документа");
  let offset = view.getUint32(end + 16, true);
  const count = view.getUint16(end + 10, true);
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const length = view.getUint16(offset + 28, true);
    const name = new TextDecoder().decode(bytes.slice(offset + 46, offset + 46 + length));
    if (name === requested) {
      const size = view.getUint32(offset + 24, true);
      if (size > 20 * 1024 * 1024) throw new Error("Документ слишком большой для предпросмотра");
      const compressedSize = view.getUint32(offset + 20, true);
      const method = view.getUint16(offset + 10, true);
      const local = view.getUint32(offset + 42, true);
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const payload = bytes.slice(start, start + compressedSize);
      if (method === 0) return new TextDecoder().decode(payload);
      if (method !== 8) throw new Error("Формат сжатия не поддерживается");
      return new Response(new Blob([payload]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
    }
    offset += 46 + length + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }
  return "";
}

