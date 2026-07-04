"use client";

import { useEffect, useRef, useState } from "react";

// Lazy global so we configure the worker exactly once.
let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;

async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const mod = await import("pdfjs-dist");
      // The worker file is copied to /public by the `copy-pdf-worker` script.
      mod.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
      return mod;
    })();
  }
  return pdfjsPromise;
}

export interface PdfPageCanvasProps {
  fileUrl: string;
  pageNumber: number;
  /** Target rendering width in CSS pixels --- height is computed from PDF aspect ratio. */
  width: number;
  className?: string;
  onSize?: (pdfWidth: number, pdfHeight: number) => void;
}

// Renders one PDF page into a <canvas> at the requested width.
// We pick devicePixelRatio so high-DPI screens stay crisp.
export function PdfPageCanvas({
  fileUrl,
  pageNumber,
  width,
  className,
  onSize,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const docRef = useRef<{
    url: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    doc: any;
  } | null>(null);
  const renderTaskRef = useRef<{ cancel: () => void; promise: Promise<unknown> } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    const cancelCurrentRender = () => {
      const renderTask = renderTaskRef.current;
      if (!renderTask) return;
      renderTaskRef.current = null;
      try {
        renderTask.cancel();
      } catch {
        /* ignore */
      }
    };

    cancelCurrentRender();

    (async () => {
      try {
        const pdfjs = await loadPdfJs();
        let doc = docRef.current?.doc;
        if (!doc || docRef.current?.url !== fileUrl) {
          if (docRef.current?.doc?.destroy) {
            try {
              await docRef.current.doc.destroy();
            } catch {
              /* ignore */
            }
          }
          doc = await pdfjs.getDocument({ url: fileUrl }).promise;
          docRef.current = { url: fileUrl, doc };
        }
        if (cancelled) return;
        const page = await doc.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        onSize?.(baseViewport.width, baseViewport.height);

        const scale = width / baseViewport.width;
        const viewport = page.getViewport({ scale });
        const dpr =
          (typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1;
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (containerRef.current) {
          containerRef.current.style.width = `${viewport.width}px`;
          containerRef.current.style.height = `${viewport.height}px`;
        }
        const renderTask = page.render({
          canvasContext: ctx,
          viewport,
        });
        renderTaskRef.current = renderTask;
        await renderTask.promise;
        if (renderTaskRef.current === renderTask) {
          renderTaskRef.current = null;
        }
        if (!cancelled) setError(null);
      } catch (e) {
        if (cancelled) return;
        if (
          e instanceof Error &&
          (e.name === "RenderingCancelledException" ||
            e.message.toLowerCase().includes("rendering cancelled"))
        ) {
          return;
        }
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
      cancelCurrentRender();
    };
  }, [fileUrl, pageNumber, width, onSize]);

  useEffect(
    () => () => {
      if (docRef.current?.doc?.destroy) {
        try {
          docRef.current.doc.destroy();
        } catch {
          /* ignore */
        }
        docRef.current = null;
      }
    },
    [],
  );

  return (
    <div
      ref={containerRef}
      className={className}
      style={{ position: "relative" }}
    >
      <canvas
        ref={canvasRef}
        className="block rounded-md shadow-sm"
        aria-label={`PDF page ${pageNumber}`}
      />
      {error && (
        <div className="absolute inset-0 flex items-center justify-center bg-red-50/90 text-xs text-red-700 dark:bg-red-950/80 dark:text-red-200">
          {error}
        </div>
      )}
    </div>
  );
}
