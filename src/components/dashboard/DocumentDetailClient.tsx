"use client";

import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn, formatBytes } from "@/lib/utils";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileText,
  Loader2,
  Play,
  RefreshCcw,
  Sparkles,
} from "lucide-react";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  canStartLesson,
  LESSON_PREVIEW_THRESHOLD_PERCENT,
  type ReadinessSummary,
} from "@/lib/lessonReadiness";

const STAGE_STEPS = [
  { key: "queued", label: "Queued", detail: "Waiting in line." },
  { key: "rendering_pages", label: "Rendering pages", detail: "Each PDF page becomes a viewer-ready image." },
  { key: "extracting_text", label: "Extracting text", detail: "Targets get coordinates so overlays line up later." },
  { key: "analyzing_pages", label: "Planning lesson", detail: "Gemini decides what to teach on each page." },
  { key: "generating_narration", label: "Writing narration", detail: "Per-page scripts get drafted." },
  { key: "generating_audio", label: "Generating audio", detail: "Voice track via Vertex TTS." },
  { key: "generating_overlays", label: "Building overlays", detail: "Pointers, highlights, callouts get timed." },
  { key: "ready", label: "Ready", detail: "Open the lesson player." },
] as const;

const STATUS_LABELS: Record<string, string> = {
  uploaded: "Uploaded",
  queued: "Queued",
  rendering_pages: "Reading PDF",
  extracting_text: "Extracting text",
  analyzing_pages: "Planning",
  generating_narration: "Narration",
  generating_audio: "Audio",
  generating_overlays: "Overlays",
  ready: "Ready",
  failed: "Failed",
};

const STATUS_VARIANT: Record<
  string,
  "secondary" | "brand" | "success" | "warning" | "destructive"
> = {
  ready: "success",
  failed: "destructive",
  queued: "warning",
  uploaded: "secondary",
  rendering_pages: "brand",
  extracting_text: "brand",
  analyzing_pages: "brand",
  generating_narration: "brand",
  generating_audio: "brand",
  generating_overlays: "brand",
};

export function DocumentDetailClient({ documentId }: { documentId: string }) {
  const retryProcessing = useMutation(api.documents.retryProcessing);
  const doc = useQuery(api.documents.getById, {
    documentId: documentId as Id<"documents">,
  });
  const readiness = useQuery(api.lesson.getReadinessSummary, {
    documentId: documentId as Id<"documents">,
  }) as ReadinessSummary | null | undefined;

  if (doc === undefined) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500 shadow-sm dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
        <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
        Loading document…
      </div>
    );
  }

  if (doc === null) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-sm dark:border-slate-800 dark:bg-slate-950">
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Document not found, or you don&rsquo;t have access to it.
        </p>
        <Link href="/">
          <Button size="sm" variant="outline" className="mt-4 gap-2">
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to home
          </Button>
        </Link>
      </div>
    );
  }

  const currentIdx = Math.max(
    0,
    STAGE_STEPS.findIndex((step) => step.key === doc.status),
  );
  const isReady = doc.status === "ready";
  const isFailed = doc.status === "failed";
  const canPreview = canStartLesson(readiness ?? null);
  const showPreviewCta = canPreview && !isReady;

  return (
    <div className="space-y-8">
      {/* Breadcrumbs */}
      <nav className="flex items-center gap-1 text-sm text-slate-500 dark:text-slate-400">
        <Link
          href="/"
          className="rounded-md px-2 py-1 transition-colors hover:bg-slate-100 hover:text-slate-950 dark:hover:bg-slate-800 dark:hover:text-slate-50"
        >
          Home
        </Link>
        <ChevronRight className="h-3.5 w-3.5 text-slate-300" />
        <span className="px-2 py-1 font-medium text-slate-700 dark:text-slate-200">
          {doc.title}
        </span>
      </nav>

      <section className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* Left: status hero card */}
        <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-950">
          {/* Header */}
          <div
            className={cn(
              "flex flex-col gap-4 border-b border-slate-200 p-6 dark:border-slate-800 sm:flex-row sm:items-start sm:justify-between",
              isReady && "bg-gradient-to-br from-brand-50/60 to-transparent dark:from-brand-950/20",
              isFailed && "bg-gradient-to-br from-red-50/60 to-transparent dark:from-red-950/20",
            )}
          >
            <div className="flex min-w-0 items-start gap-4">
              <span
                className={cn(
                  "grid h-12 w-12 shrink-0 place-items-center rounded-lg ring-1 ring-inset",
                  isReady
                    ? "bg-brand-50 text-brand-700 ring-brand-100 dark:bg-brand-950 dark:text-brand-300 dark:ring-brand-900"
                    : isFailed
                      ? "bg-red-50 text-red-600 ring-red-100 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900"
                      : "bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800",
                )}
              >
                <FileText className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h1 className="line-clamp-2 text-2xl font-semibold tracking-tight text-slate-950 dark:text-slate-50">
                  {doc.title}
                </h1>
                <p className="mt-1 truncate text-sm text-slate-500 dark:text-slate-400">
                  {doc.originalFileName}
                </p>
              </div>
            </div>
            <Badge
              variant={STATUS_VARIANT[doc.status] ?? "secondary"}
              dot={!isReady && !isFailed && doc.status !== "uploaded"}
            >
              {STATUS_LABELS[doc.status] ?? doc.status}
            </Badge>
          </div>

          {/* Body */}
          <div className="space-y-8 p-6">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="font-medium text-slate-950 dark:text-slate-50">
                  {doc.processingStage ??
                    STATUS_LABELS[doc.status] ??
                    "Processing"}
                </span>
                <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                  {doc.progressPercent}%
                </span>
              </div>
              <Progress
                value={doc.progressPercent}
                indeterminate={!isReady && !isFailed && doc.progressPercent < 5}
              />
              {readiness && readiness.totalPageCount > 0 && !isFailed && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {readiness.readyPageCount}/{readiness.totalPageCount}
                  </span>{" "}
                  page{readiness.readyPageCount === 1 ? "" : "s"} ready to watch
                  {readiness.failedPageCount > 0 && (
                    <span className="text-red-600 dark:text-red-400">
                      {" · "}
                      {readiness.failedPageCount} failed
                    </span>
                  )}
                </p>
              )}
            </div>

            {showPreviewCta && (
              <div className="flex flex-col gap-3 rounded-lg border border-emerald-200 bg-emerald-50/60 p-4 text-sm dark:border-emerald-900 dark:bg-emerald-950/20 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2.5">
                  <Play
                    className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-300"
                    fill="currentColor"
                  />
                  <div className="min-w-0">
                    <p className="font-medium text-slate-950 dark:text-slate-50">
                      You can start watching now
                    </p>
                    <p className="mt-0.5 text-xs leading-5 text-slate-600 dark:text-slate-400">
                      The first {readiness?.readyPageCount ?? 0} page
                      {readiness?.readyPageCount === 1 ? " is" : "s are"} ready.
                      The rest will keep generating in the background while you
                      watch.
                    </p>
                  </div>
                </div>
                <Link
                  href={`/documents/${doc._id}/lesson`}
                  className="shrink-0"
                >
                  <Button size="sm" className="gap-1.5">
                    <Play className="h-3.5 w-3.5" fill="currentColor" />
                    Start watching
                  </Button>
                </Link>
              </div>
            )}

            {!isReady &&
              !isFailed &&
              readiness &&
              readiness.readyPageCount > 0 &&
              readiness.readyPercent < LESSON_PREVIEW_THRESHOLD_PERCENT && (
                <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                  Lesson unlocks at {LESSON_PREVIEW_THRESHOLD_PERCENT}% of pages
                  ready ({readiness.readyPageCount}/{readiness.totalPageCount}{" "}
                  done).
                </p>
              )}

            {/* Stage steps */}
            <ol className="space-y-1.5">
              {STAGE_STEPS.map((step, index) => {
                const done = index < currentIdx || isReady;
                const active = index === currentIdx && !isReady && !isFailed;
                return (
                  <li
                    key={step.key}
                    className={cn(
                      "flex items-start gap-3 rounded-lg px-3 py-2.5 transition-colors",
                      active && "bg-brand-50/70 dark:bg-brand-950/20",
                    )}
                  >
                    <span
                      className={cn(
                        "mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold",
                        done
                          ? "bg-emerald-600 text-white"
                          : active
                            ? "bg-brand-600 text-white"
                            : "border border-slate-200 bg-white text-slate-400 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-500",
                      )}
                    >
                      {done ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : active ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        index + 1
                      )}
                    </span>
                    <div className="min-w-0">
                      <p
                        className={cn(
                          "text-sm",
                          done || active
                            ? "font-medium text-slate-950 dark:text-slate-50"
                            : "text-slate-500 dark:text-slate-400",
                        )}
                      >
                        {step.label}
                      </p>
                      <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">
                        {step.detail}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>

            {doc.errorMessage && (
              <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <p className="font-semibold">Processing issue</p>
                  <pre className="mt-2 whitespace-pre-wrap font-mono text-xs">
                    {doc.errorMessage}
                  </pre>
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2 border-t border-slate-200 pt-6 dark:border-slate-800">
              {isReady && (
                <Link href={`/documents/${doc._id}/lesson`}>
                  <Button size="lg" className="gap-2">
                    <Play className="h-4 w-4" fill="currentColor" />
                    Open lesson
                  </Button>
                </Link>
              )}
              {(isReady || isFailed || doc.errorMessage) && (
                <Button
                  size="lg"
                  variant="outline"
                  className="gap-2"
                  onClick={() =>
                    void retryProcessing({
                      documentId: doc._id as Id<"documents">,
                    })
                  }
                >
                  <RefreshCcw className="h-4 w-4" />
                  Reprocess
                </Button>
              )}
              <Link href="/">
                <Button size="lg" variant="ghost" className="gap-2">
                  <ArrowLeft className="h-4 w-4" />
                  Back to home
                </Button>
              </Link>
            </div>
          </div>
        </div>

        {/* Right: meta */}
        <aside className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-950">
            <h2 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
              Document details
            </h2>
            <dl className="mt-4 space-y-3 text-sm">
              <Detail
                label="Pages"
                value={doc.pageCount ? String(doc.pageCount) : "Pending"}
              />
              <Detail label="File size" value={formatBytes(doc.fileSize)} />
              <Detail
                label="Uploaded"
                value={new Date(doc.createdAt).toLocaleString()}
              />
              <Detail
                label="Updated"
                value={new Date(doc.updatedAt).toLocaleString()}
              />
              <Detail
                label="Pipeline"
                value={doc.pipelineVersion ?? "legacy-page-v1"}
              />
            </dl>
          </div>
          <div className="rounded-xl border border-brand-200/70 bg-brand-50/40 p-5 text-sm text-slate-700 dark:border-brand-900 dark:bg-brand-950/20 dark:text-slate-300">
            <div className="flex items-center gap-2 font-medium text-slate-950 dark:text-slate-50">
              <Sparkles className="h-4 w-4 text-brand-600 dark:text-brand-300" />
              You can leave anytime
            </div>
            <p className="mt-2 leading-6 text-slate-600 dark:text-slate-400">
              Processing keeps running in the background. Come back to this page
              anytime — the lesson will be waiting.
            </p>
            <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <Clock3 className="h-3.5 w-3.5" /> Typically 1–3 minutes per page
            </p>
          </div>
        </aside>
      </section>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3 last:border-0 last:pb-0 dark:border-slate-800">
      <dt className="text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="min-w-0 truncate text-right font-medium text-slate-950 dark:text-slate-50">
        {value}
      </dd>
    </div>
  );
}
