import { createElement, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?worker&url";
import { SidePanel } from "../ui/SidePanel";
import { Button } from "../ui";
import { deliverFile } from "./native";
import "./file-preview.css";
import { zipText } from "./document-preview";

let closeCurrent: (() => void) | undefined;

export function openBlobPreview(blob: Blob, fileName: string) {
  closeCurrent?.();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    if (closeCurrent === close) closeCurrent = undefined;
    queueMicrotask(() => { root.unmount(); host.remove(); });
  };
  closeCurrent = close;
  root.render(<FilePreview blob={blob} fileName={fileName} onClose={close} />);
}

function PdfPage({ pdf, number }: { pdf: PDFDocumentProxy; number: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "300px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let render: RenderTask | undefined;
    void pdf.getPage(number).then(async page => {
      if (cancelled || !canvas.current || !container.current) return;
      const original = page.getViewport({ scale: 1 });
      const scale = Math.min(container.current.clientWidth || 600, 1000) / original.width;
      const viewport = page.getViewport({ scale });
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      const target = canvas.current;
      target.width = Math.floor(viewport.width * ratio);
      target.height = Math.floor(viewport.height * ratio);
      target.style.width = `${viewport.width}px`;
      target.style.height = `${viewport.height}px`;
      render = page.render({ canvas: target, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      await render.promise;
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; render?.cancel(); };
  }, [pdf, number, visible]);
  return <div className="file-preview-page" ref={container}>
    {error ? <p role="alert">Не удалось показать страницу {number}.</p> :
      <canvas ref={canvas} role="img" aria-label={`Страница ${number} из ${pdf.numPages}`} />}
  </div>;
}

function PdfPreview({ blob }: { blob: Blob }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | undefined;
    void (async () => {
      const module = await import("pdfjs-dist");
      if (cancelled) return;
      module.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      task = module.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), enableXfa: false });
      const value = await task.promise;
      if (!cancelled) setPdf(value);
    })().catch(() => { if (!cancelled) setError("Не удалось открыть PDF. Можно сохранить файл и открыть его отдельно."); });
    return () => { cancelled = true; void task?.destroy(); };
  }, [blob]);
  if (error) return <p role="alert">{error}</p>;
  if (!pdf) return <div className="file-preview-skeleton" role="status" aria-label="Открываем документ" />;
  return <div className="file-preview-pages">{Array.from({ length: pdf.numPages }, (_, i) => <PdfPage key={i} pdf={pdf} number={i + 1} />)}</div>;
}


// The template stays inert. Copy only document text and structural elements,
// without attributes, URLs, forms, embedded content or executable markup.
function staticDocumentBody(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const allowed = new Set("article section div p span h1 h2 h3 h4 h5 h6 b strong i em u br ul ol li table thead tbody tfoot tr th td caption".split(" "));
  const children = (parent: ParentNode): ReactNode[] => Array.from(parent.childNodes, (node, key) => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof Element) || !allowed.has(node.localName)) return null;
    if (node.localName === "br") return <br key={key} />;
    return createElement(node.localName, { key }, children(node));
  });
  return children(template.content);
}

function OfficePreview({ blob, extension }: { blob: Blob; extension: string }) {
  const [text, setText] = useState<string>();
  const [html, setHtml] = useState<ReactNode[]>();
  const [rows, setRows] = useState<string[][]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    const xml = (value: string) => new DOMParser().parseFromString(value, "application/xml");
    void (async () => {
      if (extension === "html" || extension === "htm") {
        const body = staticDocumentBody(await blob.text());
        if (!cancelled) setHtml(body);
      } else if (extension === "docx") {
        const doc = xml(await zipText(blob, "word/document.xml"));
        const value = Array.from(doc.getElementsByTagName("w:p")).map(p => Array.from(p.getElementsByTagName("w:t")).map(t => t.textContent).join("")).join("\n");
        if (!cancelled) setText(value || "Документ не содержит текста.");
      } else if (extension === "xlsx") {
        const shared = xml(await zipText(blob, "xl/sharedStrings.xml"));
        const strings = Array.from(shared.getElementsByTagName("si")).map(p => p.textContent ?? "");
        const sheet = xml(await zipText(blob, "xl/worksheets/sheet1.xml"));
        const value = Array.from(sheet.getElementsByTagName("row")).slice(0, 1000).map(row => {
          const cells: string[] = [];
          for (const cell of Array.from(row.getElementsByTagName("c"))) {
            const letters = cell.getAttribute("r")?.match(/^[A-Z]+/)?.[0];
            const position = letters ? Array.from(letters).reduce((n, char) => n * 26 + char.charCodeAt(0) - 64, 0) - 1 : cells.length;
            if (position >= 50) continue;
            while (cells.length < position) cells.push("");
            const raw = cell.getElementsByTagName("v")[0]?.textContent ?? cell.getElementsByTagName("t")[0]?.textContent ?? "";
            cells[position] = cell.getAttribute("t") === "s" ? strings[Number(raw)] ?? "" : raw;
          }
          return cells;
        });
        if (!cancelled) setRows(value);
      } else {
        const value = await blob.text();
        if (!cancelled) setText(value.slice(0, 500000));
      }
    })().catch(() => { if (!cancelled) setError("Не удалось показать содержимое. Можно сохранить файл и открыть его отдельно."); });
    return () => { cancelled = true; };
  }, [blob, extension]);
  if (error) return <p role="alert">{error}</p>;
  if (html) return <article className="file-preview-html">{html}</article>;
  if (rows) return <div className="file-preview-table"><table><tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table></div>;
  if (text === undefined) return <div className="file-preview-skeleton" role="status" aria-label="Открываем документ" />;
  return <pre className="file-preview-text">{text}</pre>;
}

export function FilePreviewContent({ blob, fileName }: { blob: Blob; fileName: string }) {
  const [url, setUrl] = useState("");
  const extension = blob.type.split(";")[0] === "text/html" ? "html" : blob.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ? "docx" :
    blob.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ? "xlsx" : fileName.split(".").pop()?.toLowerCase() ?? "";
  useEffect(() => { const value = URL.createObjectURL(blob); setUrl(value); return () => URL.revokeObjectURL(value); }, [blob]);
  const pdf = blob.type === "application/pdf" || extension === "pdf";
  return <div className="file-preview-content">
      {pdf ? <PdfPreview blob={blob} /> : blob.type.startsWith("image/") || ["jpg", "jpeg", "png", "webp", "gif"].includes(extension) ? (url && <img className="file-preview-image" src={url} alt={fileName} />) :
        blob.type.startsWith("video/") ? <video controls src={url} aria-label={fileName} /> :
        blob.type.startsWith("audio/") ? <audio controls src={url} aria-label={fileName} /> :
        ["docx", "xlsx", "txt", "csv", "json", "xml", "log", "dxf", "html", "htm"].includes(extension) || blob.type.startsWith("text/") ? <OfficePreview blob={blob} extension={extension} /> :
        <p>Для этого формата просмотр недоступен. Сохраните файл, чтобы открыть его в подходящем приложении.</p>}
    </div>;
}

function FilePreview({ blob, fileName, onClose }: { blob: Blob; fileName: string; onClose: () => void }) {
  const [failure, setFailure] = useState("");
  return <SidePanel title={fileName} onClose={onClose} placement={window.innerWidth < 1080 ? "bottom" : "side"}
    footer={<Button onClick={() => void deliverFile(blob, fileName).catch(() => setFailure("Не удалось сохранить файл"))}>Сохранить файл</Button>}>
    {failure && <p role="alert">{failure}</p>}
    <FilePreviewContent blob={blob} fileName={fileName} />
  </SidePanel>;
}
