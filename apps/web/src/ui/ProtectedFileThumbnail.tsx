import { useEffect, useRef, useState } from "react";
import "./protected-file-thumbnail.css";

/** An authenticated, lazy image: private URLs and credentials never enter markup. */
export function ProtectedFileThumbnail({ identity, name, load, onOpen }: {
  identity: string; name: string; load: () => Promise<Blob>; onOpen: () => void;
}) {
  const host = useRef<HTMLButtonElement>(null);
  const loader = useRef(load);
  loader.current = load;
  const [source, setSource] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false, url = "";
    setSource(""); setFailed(false);
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void loader.current().then(blob => {
        if (cancelled) return;
        if (!blob.type.startsWith("image/")) { setFailed(true); return; }
        url = URL.createObjectURL(blob); setSource(url);
      }).catch(() => { if (!cancelled) setFailed(true); });
    }, { rootMargin: "160px" });
    if (host.current) observer.observe(host.current);
    return () => { cancelled = true; observer.disconnect(); if (url) URL.revokeObjectURL(url); };
  }, [identity]);
  return <button className="protected-file-thumbnail" ref={host} type="button" onClick={onOpen} aria-label={`Открыть ${name}`}>
    {source ? <img src={source} alt={name} loading="lazy" /> : <span>{failed ? "Открыть фото" : "Фото"}</span>}
  </button>;
}
