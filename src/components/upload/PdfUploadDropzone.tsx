"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn, formatBytes } from "@/lib/utils";
import { GENERATION_ENABLED } from "@/lib/demo";
import {
  AlertCircle,
  FileUp,
  Loader2,
  Sparkles,
  UploadCloud,
} from "lucide-react";

const MAX_BYTES = 25 * 1024 * 1024; // 25 MB MVP cap (matches Convex)

const DEMO_OFF_MESSAGE =
  "AI generation is disabled for now — explore the already-generated courses below.";

export function PdfUploadDropzone() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const createUploadUrl = useMutation(api.documents.createUploadUrl);
  const createDocument = useMutation(api.documents.createDocument);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);
  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  const upload = useCallback(
    async (file: File) => {
      // Explore-only demo: keep the drop zone visible but don't generate.
      if (!GENERATION_ENABLED) {
        showToast(DEMO_OFF_MESSAGE);
        return;
      }
      setError(null);
      if (!file.name.toLowerCase().endsWith(".pdf")) {
        setError("Please choose a PDF file.");
        return;
      }
      if (
        file.type &&
        !file.type.toLowerCase().includes("pdf") &&
        file.type !== "application/octet-stream"
      ) {
        setError("That doesn't look like a PDF file.");
        return;
      }
      if (file.size > MAX_BYTES) {
        setError(
          `PDF is too big (${formatBytes(file.size)}). Max ${formatBytes(MAX_BYTES)}.`,
        );
        return;
      }

      setUploading(true);
      setProgress(5);
      try {
        const url = await createUploadUrl();
        setProgress(15);
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": file.type || "application/pdf" },
          body: file,
        });
        if (!res.ok) {
          throw new Error(`Upload failed: ${res.status}`);
        }
        const { storageId } = (await res.json()) as { storageId: string };
        setProgress(80);

        const { documentId } = await createDocument({
          title: file.name.replace(/\.pdf$/i, ""),
          originalFileName: file.name,
          fileStorageId: storageId as unknown as never, // server-validated
          mimeType: file.type || "application/pdf",
          fileSize: file.size,
        });

        setProgress(100);
        router.push(`/documents/${documentId}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setUploading(false);
        setProgress(0);
      }
    },
    [createUploadUrl, createDocument, router, showToast],
  );

  const pickPdf = useCallback(() => {
    if (!GENERATION_ENABLED) {
      showToast(DEMO_OFF_MESSAGE);
      return;
    }
    inputRef.current?.click();
  }, [showToast]);

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!uploading) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (uploading) return;
        if (!GENERATION_ENABLED) {
          showToast(DEMO_OFF_MESSAGE);
          return;
        }
        const file = e.dataTransfer.files?.[0];
        if (file) void upload(file);
      }}
      className={cn(
        "relative overflow-hidden rounded-2xl border-2 border-dashed bg-white p-10 transition-all",
        dragOver
          ? "border-brand-500 bg-brand-50 ring-4 ring-brand-200"
          : "border-slate-300 hover:border-slate-400",
        uploading && "pointer-events-none",
      )}
    >
      {/* Decorative background */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 bg-dot-grid opacity-50"
      />

      <div className="flex flex-col items-center gap-4 text-center">
        <div
          className={cn(
            "grid h-14 w-14 place-items-center rounded-full transition-all",
            dragOver
              ? "bg-brand-600 text-white shadow-lg shadow-brand-700/30"
              : "bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-100 dark:bg-brand-950 dark:text-brand-300 dark:ring-brand-900",
          )}
        >
          {uploading ? (
            <Loader2 className="h-6 w-6 animate-spin" />
          ) : (
            <UploadCloud className="h-6 w-6" />
          )}
        </div>

        <div>
          <h3 className="text-base font-semibold text-slate-950 dark:text-slate-50">
            {uploading
              ? "Uploading…"
              : dragOver
                ? "Drop to start lesson"
                : "Drop a PDF, or pick one"}
          </h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            PDFs up to {formatBytes(MAX_BYTES)} · processing starts on upload
          </p>
        </div>

        {!uploading && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={pickPdf}
              className="gap-2"
            >
              <FileUp className="h-4 w-4" />
              Choose PDF
            </Button>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              or drag &amp; drop here
            </span>
          </div>
        )}

        {uploading && (
          <div className="w-full max-w-sm space-y-2">
            <Progress value={progress} />
            <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {progress}% · uploading securely to Convex storage
            </p>
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
            e.target.value = "";
          }}
        />

        {error && (
          <div className="flex w-full max-w-sm items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-left text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <p>{error}</p>
          </div>
        )}
      </div>

      {/* Toast — shown when generation is disabled (explore-only demo). */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-900 px-4 py-2.5 text-sm font-medium text-white shadow-lg">
          <Sparkles className="h-4 w-4 text-brand-300" />
          {toast}
        </div>
      )}
    </div>
  );
}
