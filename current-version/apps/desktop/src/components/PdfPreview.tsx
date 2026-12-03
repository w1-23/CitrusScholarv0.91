import { useEffect, useRef, useState } from "react";
import { useLocale } from "../lib/locale.js";

/** Renders the first page of a local PDF entirely in the renderer (no upload). */
export function PdfPreview({ dataUrl }: { dataUrl: string }) {
  const { t } = useLocale();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pages, setPages] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        const base64 = dataUrl.split(",")[1] ?? "";
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        const doc = await pdfjs.getDocument({ data: bytes }).promise;
        if (cancelled) return;
        setPages(doc.numPages);
        console.log(`[pdf-preview] pages=${doc.numPages}`);
        const page = await doc.getPage(1);
        const viewport = page.getViewport({ scale: 1.4 });
        const target = canvas.current;
        if (!target) return;
        target.width = viewport.width;
        target.height = viewport.height;
        await page.render({ canvasContext: target.getContext("2d")!, viewport } as any).promise;
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dataUrl]);

  if (error) return <details className="hint"><summary>{t("PDF 预览失败，可以用系统阅读器打开。", "The PDF could not be previewed. Open it in the default reader.")}</summary>{error}</details>;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <canvas ref={canvas} style={{ maxWidth: "100%", border: "1px solid var(--line)", borderRadius: 8 }} />
      <div className="hint" style={{ textAlign: "left" }}>
        {pages ? t(`共 ${pages} 页，预览第 1 页；完整内容请用「打开」。`, `Previewing page 1 of ${pages}. Choose Open to view the full PDF.`) : t("正在渲染 PDF…", "Rendering PDF…")}
      </div>
    </div>
  );
}
