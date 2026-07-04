"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { PageTarget, TimedOverlay } from "../../../convex/aiSchemas";
import {
  ScenePlayer,
  ScenePlayerLoading,
  useScenePlayerQueries,
  useLessonProgress,
  type EngineSnapshot,
  type PageLessonData,
  type SceneLessonData,
} from "./ScenePlayer";
import {
  type SceneActionRecord,
} from "./actionEngine";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import Link from "next/link";
import { ArrowLeft, Loader2 } from "lucide-react";
import { LessonRightPanel } from "./LessonRightPanel";
import { LessonInteractionProvider } from "./LessonInteractionContext";
import {
  getInProgressPageNumber,
  type ReadinessSummary,
} from "@/lib/lessonReadiness";

export function LessonPlayer({ documentId }: { documentId: string }) {
  const docId = documentId as Id<"documents">;
  const [pdfSize, setPdfSize] = useState<{ w: number; h: number } | null>(null);
  const [debugOverlays, setDebugOverlays] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [currentSceneId, setCurrentSceneId] = useState<string | null>(null);
  const [isCompactLayout, setIsCompactLayout] = useState(false);
  const lastProgressSnapshotRef = useRef<EngineSnapshot | null>(null);
  // Cached PDF URL across chapter switches. The Convex queries for the
  // active scene cycle through `undefined` (loading) for a render or two
  // between chapters, which would otherwise drop fileUrl back to null and
  // briefly render the "PDF not available" placeholder. Holding the most
  // recent URL in state means the viewer reuses it during the transition
  // gap and chapter switches feel continuous.
  const [cachedFileUrl, setCachedFileUrl] = useState<string | null>(null);

  const scenes = useQuery(api.lesson.listScenes, { documentId: docId });
  const pages = useQuery(api.lesson.listPages, { documentId: docId });
  const readiness = useQuery(api.lesson.getReadinessSummary, {
    documentId: docId,
  }) as ReadinessSummary | null | undefined;
  const { progress, update: updateProgress } = useLessonProgress(docId);
  const lessonFlowScenes = useMemo(
    () => (scenes ?? []).filter(isLessonFlowScene),
    [scenes],
  );
  const panelDirection = isCompactLayout ? "vertical" : "horizontal";

  const readyPageNumbers = useMemo(() => {
    if (!readiness) return new Set<number>();
    return new Set(readiness.perPage.filter((p) => p.ready).map((p) => p.pageNumber));
  }, [readiness]);

  const failedPageNumbers = useMemo(() => {
    if (!readiness) return new Set<number>();
    return new Set(readiness.perPage.filter((p) => p.failed).map((p) => p.pageNumber));
  }, [readiness]);

  const inProgressPageNumber = useMemo(
    () => getInProgressPageNumber(readiness),
    [readiness],
  );

  const isSceneReady = useCallback(
    (scene: LessonFlowScene): boolean => {
      // Activity scenes (quiz, summary) only get inserted at finalize, so by
      // the time they exist the document is fully ready.
      if (scene.type !== "pdf_page") return true;
      if (!readiness) return true; // optimistic until we know
      if (scene.pageNumber === null) return true;
      return readyPageNumbers.has(scene.pageNumber);
    },
    [readiness, readyPageNumbers],
  );

  // Derive the active scene without copying it into state. The user's last
  // explicit choice (currentSceneId) wins. Otherwise we resume from saved
  // progress when available, otherwise default to the first ready scene so
  // a user entering a partially-generated lesson lands on something playable.
  const currentScene = useMemo(() => {
    if (lessonFlowScenes.length === 0) return null;
    if (currentSceneId) {
      const explicit = lessonFlowScenes.find((s) => s._id === currentSceneId);
      if (explicit) return explicit;
    }
    if (progress?.currentSceneId) {
      const resumed = lessonFlowScenes.find(
        (s) => s._id === progress.currentSceneId,
      );
      if (resumed) return resumed;
    }
    if (progress?.currentPageNumber) {
      const resumedPage = lessonFlowScenes.find(
        (s) => s.pageNumber === progress.currentPageNumber,
      );
      if (resumedPage) return resumedPage;
    }
    // Prefer the first scene whose underlying page is ready. Falls back to the
    // first scene if we don't yet know readiness or nothing is ready.
    const firstReady = lessonFlowScenes.find(isSceneReady);
    return firstReady ?? lessonFlowScenes[0];
  }, [lessonFlowScenes, currentSceneId, progress, isSceneReady]);

  const sceneIndex = useMemo(() => {
    if (!currentScene) return -1;
    return lessonFlowScenes.findIndex((s) => s._id === currentScene._id);
  }, [lessonFlowScenes, currentScene]);

  const hasPrev = sceneIndex > 0;
  const hasNext = sceneIndex >= 0 && sceneIndex < lessonFlowScenes.length - 1;

  const goToScene = useCallback(
    (sceneId: string) => {
      if (sceneId === currentSceneId) return;
      setCurrentSceneId(sceneId);
    },
    [currentSceneId],
  );

  const handlePrev = useCallback(() => {
    if (sceneIndex <= 0) return;
    goToScene(lessonFlowScenes[sceneIndex - 1]._id);
  }, [lessonFlowScenes, sceneIndex, goToScene]);

  const handleNext = useCallback(() => {
    if (sceneIndex < 0 || sceneIndex >= lessonFlowScenes.length - 1) return;
    // Skip past chapters whose page is still being prepared; if everything
    // ahead is busy, fall back to the next chapter (it'll show a placeholder).
    const next =
      lessonFlowScenes
        .slice(sceneIndex + 1)
        .find((scene) => isSceneReady(scene)) ?? lessonFlowScenes[sceneIndex + 1];
    goToScene(next._id);
  }, [lessonFlowScenes, sceneIndex, goToScene, isSceneReady]);

  const handleComplete = useCallback(() => {
    if (sceneIndex < 0) return;
    if (sceneIndex < lessonFlowScenes.length - 1) {
      const next = lessonFlowScenes
        .slice(sceneIndex + 1)
        .find((scene) => isSceneReady(scene));
      if (!next) return; // wait for more pages to finish before auto-advancing
      setTimeout(() => {
        goToScene(next._id);
      }, 600);
    }
  }, [lessonFlowScenes, sceneIndex, goToScene, isSceneReady]);

  const handleProgress = useCallback(
    (snapshot: EngineSnapshot) => {
      lastProgressSnapshotRef.current = snapshot;
    },
    [],
  );

  // Persist progress whenever the current scene changes or the engine status
  // updates to something interesting (paused / complete / waiting).
  useEffect(() => {
    if (!currentScene) return;
    const snap = lastProgressSnapshotRef.current;
    const status = snap?.status ?? "idle";
    void updateProgress({
      documentId: docId,
      currentSceneId: currentScene._id as Id<"lessonScenes">,
      currentPageNumber: currentScene.pageNumber ?? undefined,
      currentActionOrder: snap?.currentActionOrder ?? undefined,
      status,
    }).catch(() => {
      /* ignore - progress is best-effort */
    });
  }, [docId, currentScene, updateProgress]);

  const onPdfSize = useCallback((w: number, h: number) => {
    setPdfSize((cur) =>
      cur && cur.w === w && cur.h === h ? cur : { w, h },
    );
  }, []);

  const { pageLessonData, sceneLessonData } = useScenePlayerQueries({
    documentId: docId,
    scene: currentScene
      ? {
          _id: currentScene._id,
          type: currentScene.type,
          pageNumber: currentScene.pageNumber,
        }
      : { _id: "", type: "pdf_page", pageNumber: null },
    fetchSceneData: !!currentScene && currentScene.type !== "pdf_page",
  });

  useEffect(() => {
    const query = window.matchMedia("(max-width: 1023px)");
    const update = () => setIsCompactLayout(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const activePageLessonData =
    currentScene?.type === "pdf_page" &&
    pageLessonData?.page.pageNumber === currentScene.pageNumber
      ? pageLessonData
      : null;

  const pageData: PageLessonData | null = useMemo(() => {
    if (!activePageLessonData) return null;

    return {
      page: {
        _id: String(activePageLessonData.page._id),
        pageNumber: activePageLessonData.page.pageNumber,
        width: activePageLessonData.page.width,
        height: activePageLessonData.page.height,
        imageUrl: activePageLessonData.page.imageUrl,
        thumbnailUrl: activePageLessonData.page.thumbnailUrl,
      },
      audio: null,
      explanation: activePageLessonData.explanation
        ? {
            pageSummary: activePageLessonData.explanation.pageSummary,
            teachingGoal: activePageLessonData.explanation.teachingGoal ?? null,
            narrationSegments: (activePageLessonData.explanation
              .narrationSegments as Array<{ id: string; text: string }>).map(
              (segment) => ({ id: segment.id, text: segment.text }),
            ),
          }
        : null,
      overlays: (activePageLessonData.overlays ?? []).map((o): TimedOverlay => ({
        id: String(o._id),
        overlayType: o.overlayType,
        start: o.start,
        end: o.end,
        x: o.x ?? undefined,
        y: o.y ?? undefined,
        width: o.width ?? undefined,
        height: o.height ?? undefined,
        x2: o.x2 ?? undefined,
        y2: o.y2 ?? undefined,
        text: o.text ?? undefined,
        animation: o.animation ?? undefined,
        targetBlockKeys: o.targetBlockKeys ?? undefined,
      })),
      sceneActions: (activePageLessonData.sceneActions ?? []).map(
        (action): SceneActionRecord => ({
          _id: String(action._id),
          order: action.order,
          actionId: action.actionId,
          actionType: action.actionType,
          targetKey: action.targetKey ?? null,
          targetKeys: action.targetKeys ?? [],
          text: action.text ?? null,
          audioUrl: action.audioUrl ?? null,
          audioScope:
            normalizeAudioScope(action.audioScope ?? action.action.audioScope) ??
            (action.audioUrl ? "speech_action" : "none"),
          duration: action.duration ?? null,
          start: action.start ?? null,
          end: action.end ?? null,
          source: action.source,
          validated: action.validated,
          action: action.action,
        }),
      ),
      targets: (activePageLessonData.targets ?? []).map((t): PageTarget => ({
        targetKey: t.targetKey,
        kind: t.kind,
        label: t.label,
        text: t.text ?? undefined,
        x: t.x,
        y: t.y,
        width: t.width,
        height: t.height,
        order: t.order,
        source: t.source,
        confidence: t.confidence,
      })),
      quiz: activePageLessonData.quiz ?? null,
    };
  }, [activePageLessonData]);

  const activeSceneLessonData =
    currentScene?.type !== "pdf_page" &&
    sceneLessonData?.scene._id === currentScene?._id
      ? sceneLessonData
      : null;

  const sceneData: SceneLessonData | null = useMemo(() => {
    if (!activeSceneLessonData) return null;
    return {
      scene: {
        _id: String(activeSceneLessonData.scene._id),
        type: activeSceneLessonData.scene.type,
        order: activeSceneLessonData.scene.order,
        title: activeSceneLessonData.scene.title,
        objective: activeSceneLessonData.scene.objective,
        sourcePageNumbers: activeSceneLessonData.scene.sourcePageNumbers,
        content: activeSceneLessonData.scene.content,
      },
      sceneActions: (activeSceneLessonData.sceneActions ?? []).map(
        (action): SceneActionRecord => ({
          _id: String(action._id),
          order: action.order,
          actionId: action.actionId,
          actionType: action.actionType,
          targetKey: action.targetKey ?? null,
          targetKeys: action.targetKeys ?? [],
          text: action.text ?? null,
          audioUrl: action.audioUrl ?? null,
          audioScope: normalizeAudioScope(
            action.audioScope ?? action.action.audioScope,
          ) ?? (action.audioUrl ? "speech_action" : "none"),
          duration: action.duration ?? null,
          start: action.start ?? null,
          end: action.end ?? null,
          source: action.source,
          validated: action.validated,
          action: action.action,
        }),
      ),
      widget: activeSceneLessonData.widget,
      quizzes: activeSceneLessonData.quizzes,
      whiteboardSnapshot: activeSceneLessonData.whiteboardSnapshot,
    };
  }, [activeSceneLessonData]);

  // Pull the PDF URL out of whichever query has it. Computed before the
  // early returns so the caching effect below stays unconditional.
  const fileUrlFromQuery =
    pageLessonData?.document.fileUrl ?? sceneLessonData?.document.fileUrl ?? null;
  useEffect(() => {
    if (!fileUrlFromQuery || fileUrlFromQuery === cachedFileUrl) return;
    // Defer the cache update so React doesn't see a synchronous setState
    // inside an effect (which is now disallowed by react-hooks lint).
    const id = window.setTimeout(() => setCachedFileUrl(fileUrlFromQuery), 0);
    return () => window.clearTimeout(id);
  }, [fileUrlFromQuery, cachedFileUrl]);

  if (scenes === undefined || pages === undefined) {
    return <ScenePlayerLoading />;
  }
  if (!scenes || scenes.length === 0 || lessonFlowScenes.length === 0) {
    return (
      <div className="rounded-md border border-slate-200 bg-white p-6 text-sm text-slate-700 shadow-sm">
        Lesson not ready yet.
        <Link href="/" className="ml-2 font-medium text-slate-950 underline">
          Back to home
        </Link>
      </div>
    );
  }
  if (!currentScene) {
    return <ScenePlayerLoading />;
  }

  const documentTitle =
    pageLessonData?.document.title ?? sceneLessonData?.document.title ?? "Lesson";
  const fileUrl = fileUrlFromQuery ?? cachedFileUrl;
  const pageCount =
    pageLessonData?.document.pageCount ?? pages?.length ?? lessonFlowScenes.length;
  const currentPageNumber =
    currentScene.pageNumber ?? currentScene.sourcePageNumbers[0] ?? 1;
  const currentSceneIsReady = isSceneReady(currentScene);
  const currentSceneIsBeingPrepared =
    currentScene.type === "pdf_page" &&
    !currentSceneIsReady &&
    !(readiness && currentScene.pageNumber !== null &&
      failedPageNumbers.has(currentScene.pageNumber));
  const currentSceneFailed =
    currentScene.type === "pdf_page" &&
    readiness !== undefined &&
    readiness !== null &&
    currentScene.pageNumber !== null &&
    failedPageNumbers.has(currentScene.pageNumber);

  return (
    <div className="flex h-[100dvh] min-h-0 w-full flex-col overflow-hidden bg-slate-50 text-slate-950">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <Link
            href="/"
            aria-label="Back to home"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-slate-200 bg-white text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight text-slate-950 sm:text-base">
              {documentTitle}
            </h1>
            <p className="truncate text-[11px] text-slate-500">
              Page {currentPageNumber} of {pageCount} · Chapter{" "}
              {sceneIndex + 1}/{lessonFlowScenes.length}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-xs">
          <Link
            href={`/documents/${documentId}`}
            className="hidden h-8 items-center rounded-md border border-slate-200 bg-white px-3 font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 sm:inline-flex"
          >
            Status
          </Link>
          <Link
            href="/"
            className="inline-flex h-8 items-center rounded-md bg-slate-950 px-3 font-medium text-white transition-colors hover:bg-slate-800"
          >
            Home
          </Link>
        </div>
      </header>

      {readiness && !readiness.isFullyReady && !readiness.isFailed && (
        <GeneratingBanner
          readyPageCount={readiness.readyPageCount}
          totalPageCount={readiness.totalPageCount}
          processingStage={readiness.processingStage}
          inProgressPageNumber={inProgressPageNumber}
        />
      )}

      <LessonInteractionProvider>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <ResizablePanelGroup
          key={panelDirection}
          direction={panelDirection}
          resizeTargetMinimumSize={{ fine: 10, coarse: 28 }}
          className="min-h-0 flex-1"
        >
          <ResizablePanel
            id="lesson-stage"
            defaultSize={isCompactLayout ? "62%" : "62%"}
            minSize={isCompactLayout ? "320px" : "440px"}
          >
            <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-slate-50">
              <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 p-3 sm:p-4">
                  <ScenePlayer
                    documentId={docId}
                    documentTitle={documentTitle}
                    fileUrl={fileUrl}
                    pageCount={pageCount}
                    scene={currentScene}
                    chapters={lessonFlowScenes}
                    onSelectChapter={goToScene}
                    pageLessonData={pageData}
                    sceneLessonData={sceneData}
                    pdfSize={pdfSize}
                    onPdfSize={onPdfSize}
                    debugOverlays={debugOverlays}
                    onDebugOverlaysChange={setDebugOverlays}
                    playbackRate={playbackRate}
                    onRateChange={setPlaybackRate}
                    onPrev={handlePrev}
                    onNext={handleNext}
                    hasPrev={hasPrev}
                    hasNext={hasNext}
                    onComplete={handleComplete}
                    onProgress={handleProgress}
                    isCurrentScenePending={currentSceneIsBeingPrepared}
                    isCurrentSceneFailed={currentSceneFailed}
                  />
                </div>
              </div>
            </div>
          </ResizablePanel>

          <ResizableHandle withHandle />

          <ResizablePanel
            id="learning-panel"
            defaultSize={isCompactLayout ? "38%" : "38%"}
            minSize={isCompactLayout ? "240px" : "320px"}
            maxSize="50%"
          >
            <LessonRightPanel
              documentId={docId}
              currentPageNumber={currentPageNumber}
            />
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      </LessonInteractionProvider>
    </div>
  );
}

function GeneratingBanner({
  readyPageCount,
  totalPageCount,
  processingStage,
  inProgressPageNumber,
}: {
  readyPageCount: number;
  totalPageCount: number;
  processingStage: string | null;
  inProgressPageNumber: number | null;
}) {
  const percent =
    totalPageCount > 0
      ? Math.min(100, Math.round((readyPageCount / totalPageCount) * 100))
      : 0;
  return (
    <div className="shrink-0 border-b border-teal-100 bg-teal-50/70 px-3 py-2 text-[12px] text-teal-900 sm:px-4">
      <div className="mx-auto flex w-full max-w-5xl items-center gap-3">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-teal-700" />
        <p className="min-w-0 flex-1 truncate">
          <span className="font-semibold">
            {readyPageCount}/{totalPageCount} pages ready
          </span>
          <span className="text-teal-700/80">
            {" · "}
            {processingStage ??
              (inProgressPageNumber
                ? `Preparing page ${inProgressPageNumber}…`
                : "Preparing remaining pages…")}
          </span>
        </p>
        <div className="hidden h-1.5 w-32 overflow-hidden rounded-full bg-teal-200/60 sm:block">
          <div
            className="h-full rounded-full bg-teal-600 transition-[width] duration-300"
            style={{ width: `${percent}%` }}
          />
        </div>
        <span className="hidden font-mono text-[11px] tabular-nums text-teal-800 sm:inline">
          {percent}%
        </span>
      </div>
    </div>
  );
}

type LessonFlowScene = {
  _id: string;
  type:
    | "pdf_page"
    | "visualization"
    | "whiteboard"
    | "quiz"
    | "interactive"
    | "summary";
  title: string;
  pageNumber: number | null;
  sourcePageNumbers: number[];
  content: Record<string, unknown>;
  durationSec: number | null;
};

function isLessonFlowScene(scene: {
  _id: string;
  type:
    | "pdf_page"
    | "visualization"
    | "whiteboard"
    | "quiz"
    | "interactive"
    | "summary";
  title: string;
  pageNumber: number | null;
  sourcePageNumbers: number[];
  content: Record<string, unknown>;
  durationSec: number | null;
}): boolean {
  return (
    scene.type === "pdf_page" ||
    scene.type === "quiz" ||
    scene.type === "summary"
  );
}

function normalizeAudioScope(
  value: unknown,
): "none" | "page_audio" | "speech_action" | null {
  return value === "none" ||
    value === "page_audio" ||
    value === "speech_action"
    ? value
    : null;
}
