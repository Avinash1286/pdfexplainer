"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  AlertCircle,
  ArrowUpRight,
  FileText,
  Loader2,
  Play,
  Search,
  Trash2,
} from "lucide-react";
import type { Id } from "../../../convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { GENERATION_ENABLED } from "@/lib/demo";
import {
  canStartLesson,
  LESSON_PREVIEW_THRESHOLD_PERCENT,
  type ReadinessSummary,
} from "@/lib/lessonReadiness";
import type { FunctionReturnType } from "convex/server";

type DocSummary = FunctionReturnType<typeof api.documents.listMine>[number];

const STATUS_LABELS: Record<string, string> = {
  uploaded: "Uploaded",
  queued: "Queued",
  rendering_pages: "Reading PDF",
  extracting_text: "Reading PDF",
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
  uploaded: "secondary",
  queued: "warning",
  rendering_pages: "brand",
  extracting_text: "brand",
  analyzing_pages: "brand",
  generating_narration: "brand",
  generating_audio: "brand",
  generating_overlays: "brand",
};

export function DocumentList({
  limit,
  showSearch = true,
}: {
  /** Cap the number of rows shown (e.g. "recent" on Home). */
  limit?: number;
  /** Show the search field + count (Courses shows it; Home doesn't). */
  showSearch?: boolean;
} = {}) {
  const docs = useQuery(api.documents.listMine);
  const remove = useMutation(api.documents.deleteDocument);
  const [query, setQuery] = useState("");

  const filteredDocs = useMemo(() => {
    const base = [...(docs ?? [])].sort((a, b) => b.createdAt - a.createdAt);
    const needle = query.trim().toLowerCase();
    const matched = needle
      ? base.filter((doc) =>
          `${doc.title} ${doc.originalFileName} ${doc.status}`
            .toLowerCase()
            .includes(needle),
        )
      : base;
    return typeof limit === "number" ? matched.slice(0, limit) : matched;
  }, [docs, query, limit]);

  if (docs === undefined) {
    return <DocumentListSkeleton />;
  }

  if (docs.length === 0) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
        <div className="grid h-14 w-14 place-items-center rounded-full bg-slate-100 text-slate-400">
          <FileText className="h-6 w-6" />
        </div>
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            No PDFs yet
          </h3>
          <p className="mx-auto mt-1.5 max-w-sm text-sm leading-6 text-slate-500">
            Upload a PDF from the Home tab to generate your first lesson.
            You&rsquo;ll see it appear here as it&rsquo;s processed.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Search bar */}
      {showSearch && (
        <div className="flex items-center gap-3">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search documents…"
              className="pl-9"
            />
          </div>
          <span className="hidden whitespace-nowrap text-[13px] font-medium text-slate-500 sm:block">
            {filteredDocs.length} of {docs.length}
          </span>
        </div>
      )}

      {/* Card list */}
      <ul className="space-y-2.5">
        {filteredDocs.map((doc) => (
          <DocumentRow key={doc._id} doc={doc} onDelete={remove} />
        ))}

        {filteredDocs.length === 0 && (
          <li className="rounded-2xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">
            No documents match &ldquo;{query}&rdquo;.
          </li>
        )}
      </ul>
    </div>
  );
}

function DocumentRow({
  doc,
  onDelete,
}: {
  doc: DocSummary;
  onDelete: (args: { documentId: Id<"documents"> }) => Promise<unknown>;
}) {
  const isReady = doc.status === "ready";
  const isFailed = doc.status === "failed";
  const inProgress = !isReady && !isFailed;

  // Only fetch per-page readiness while the document is mid-pipeline. Once the
  // doc is fully "ready" we skip the query to keep the library list cheap.
  const readiness = useQuery(
    api.lesson.getReadinessSummary,
    inProgress ? { documentId: doc._id as Id<"documents"> } : "skip",
  ) as ReadinessSummary | null | undefined;

  const canPreview =
    isReady ||
    (inProgress && canStartLesson(readiness ?? null));
  const showReadinessHint =
    inProgress && readiness && readiness.readyPageCount > 0;

  return (
    <li
      className={cn(
        "group relative flex flex-col gap-4 rounded-2xl border bg-white p-4 transition-all hover:shadow-md hover:shadow-slate-900/5 sm:flex-row sm:items-center sm:gap-6 sm:p-5",
        "border-slate-200/80",
        canPreview && "hover:border-brand-300",
      )}
    >
      {/* Icon + title */}
      <Link
        href={
          canPreview
            ? `/documents/${doc._id}/lesson`
            : `/documents/${doc._id}`
        }
        className="flex min-w-0 flex-1 items-start gap-3"
      >
        <span
          className={cn(
            "grid h-11 w-11 shrink-0 place-items-center rounded-xl",
            isReady
              ? "bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-100"
              : isFailed
                ? "bg-red-50 text-red-600 ring-1 ring-inset ring-red-100"
                : "bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200",
          )}
        >
          <FileText className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[15px] font-semibold text-slate-950 group-hover:text-brand-700 dark:text-slate-50 dark:group-hover:text-brand-300">
              {doc.title}
            </span>
            <Badge
              variant={STATUS_VARIANT[doc.status] ?? "secondary"}
              dot={inProgress}
            >
              {STATUS_LABELS[doc.status] ?? doc.status}
            </Badge>
            {showReadinessHint && (
              <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                {readiness!.readyPageCount}/{readiness!.totalPageCount} ready
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span>
              {doc.pageCount
                ? `${doc.pageCount} page${doc.pageCount === 1 ? "" : "s"}`
                : "Page count pending"}
            </span>
            <span aria-hidden>·</span>
            <span>
              {new Date(doc.createdAt).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </span>
          </div>

          {inProgress && (
            <div className="mt-3 max-w-md space-y-1">
              <Progress value={doc.progressPercent} tone="brand" />
              <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {doc.processingStage ?? "Processing"} · {doc.progressPercent}%
                {readiness && readiness.readyPageCount > 0
                  ? ` · ${readiness.readyPageCount}/${readiness.totalPageCount} pages ready`
                  : ""}
              </p>
            </div>
          )}

          {isFailed && doc.errorMessage && (
            <div className="mt-2 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <p className="line-clamp-2">{doc.errorMessage}</p>
            </div>
          )}
        </div>
      </Link>

      {/* Actions */}
      <div className="flex shrink-0 items-center gap-1.5 self-start sm:self-center">
        {canPreview ? (
          <Link href={`/documents/${doc._id}/lesson`}>
            <Button size="sm" className="gap-1.5">
              <Play className="h-3.5 w-3.5" fill="currentColor" />
              {isReady ? "Open lesson" : "Start watching"}
            </Button>
          </Link>
        ) : (
          <Link href={`/documents/${doc._id}`}>
            <Button size="sm" variant="outline" className="gap-1.5">
              {inProgress &&
              readiness &&
              readiness.readyPageCount > 0 &&
              readiness.readyPercent < LESSON_PREVIEW_THRESHOLD_PERCENT
                ? "Almost ready"
                : "Progress"}
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        )}
        {GENERATION_ENABLED && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Delete document"
            title="Delete document"
            onClick={() => {
              if (confirm("Delete this document and its lesson?")) {
                void onDelete({ documentId: doc._id as Id<"documents"> });
              }
            }}
            className="text-slate-400 hover:text-red-600 dark:hover:text-red-400"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
    </li>
  );
}

function DocumentListSkeleton() {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <div className="h-10 w-full max-w-sm rounded-lg shimmer" />
      </div>
      <ul className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <li
            key={i}
            className="flex items-center gap-4 rounded-2xl border border-slate-200/80 bg-white p-5"
          >
            <div className="h-11 w-11 shrink-0 rounded-xl shimmer" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-2/5 rounded shimmer" />
              <div className="h-2.5 w-1/4 rounded shimmer" />
            </div>
            <div className="h-9 w-28 rounded-md shimmer" />
          </li>
        ))}
      </ul>
      <p className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
        <Loader2 className="h-3 w-3 animate-spin" /> Loading documents
      </p>
    </div>
  );
}
