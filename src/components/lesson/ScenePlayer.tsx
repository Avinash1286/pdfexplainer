"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { PageTarget, TimedOverlay } from "../../../convex/aiSchemas";
import { PdfPageCanvas } from "./PdfPageCanvas";
import { OverlayLayer } from "./OverlayLayer";
import { TargetAnchorLayer } from "./TargetAnchorLayer";
import { QuizGateCard } from "./QuizGateCard";
import { VisualizationScene } from "./VisualizationScene";
import {
  InteractiveWidgetRenderer,
  type InteractiveWidgetRendererHandle,
} from "./InteractiveWidgetRenderer";
import {
  ActionEngine,
  buildSceneTranscript,
  readVisualizationConfig,
  type EngineSnapshot,
  type SceneActionRecord,
  type VisualizationState,
  type WidgetMessage,
} from "./actionEngine";
import { PlayerControls } from "./PlayerControls";
import { SketchCanvas } from "./SketchCanvas";
import { useLessonInteraction } from "./LessonInteractionContext";
import {
  AlertCircle,
  Loader2,
  ChevronLeft,
  ChevronRight,
  MousePointerClick,
  Crosshair,
  PenLine,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { GENERATION_ENABLED } from "@/lib/demo";

const EMPTY_OVERLAYS: TimedOverlay[] = [];

/**
 * Detect the various forms of "play() was interrupted" that browsers throw
 * when we preempt one audio request with another (chapter switch / scrub /
 * fast pause+play). These are not real errors and shouldn't be surfaced.
 */
function isPlayInterruptedError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === "AbortError") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /interrupted|aborted/i.test(msg);
}

/**
 * Detect the browser's autoplay gating. Different browsers throw subtly
 * different DOMException names for it.
 */
function isAutoplayBlockedError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError") return true;
    if (err.name === "AbortError" && /autoplay/i.test(err.message)) return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /not allowed|autoplay|user (gesture|interaction)/i.test(msg);
}

export interface ScenePlayerProps {
  documentId: Id<"documents">;
  documentTitle: string;
  fileUrl: string | null;
  pageCount: number;
  // Current scene to play.
  scene: {
    _id: string;
    type:
      | "pdf_page"
      | "visualization"
      | "whiteboard"
      | "quiz"
      | "interactive"
      | "summary";
    title: string;
    objective: string;
    pageId?: string | null;
    pageNumber?: number | null;
    sourcePageNumbers: number[];
    content: Record<string, unknown>;
  };
  /** Full lesson chapter list — used to render the chaptered timeline. */
  chapters: ChapterTimelineItem[];
  onSelectChapter: (sceneId: string, seekSec?: number) => void;
  pageLessonData: PageLessonData | null;
  sceneLessonData: SceneLessonData | null;
  pdfSize: { w: number; h: number } | null;
  onPdfSize: (w: number, h: number) => void;
  debugOverlays: boolean;
  onDebugOverlaysChange: (value: boolean) => void;
  playbackRate: number;
  onRateChange: (rate: number) => void;
  onPrev: () => void;
  onNext: () => void;
  hasPrev: boolean;
  hasNext: boolean;
  onComplete: () => void;
  onProgress: (snapshot: EngineSnapshot) => void;
  /**
   * The current pdf_page scene's underlying page hasn't finished generating
   * yet. The PDF can still be shown as a backdrop, but narration/overlays
   * are not yet available.
   */
  isCurrentScenePending?: boolean;
  /** The current page failed permanently. */
  isCurrentSceneFailed?: boolean;
}

export interface ChapterTimelineItem {
  _id: string;
  type: string;
  title: string;
  pageNumber: number | null;
  durationSec: number | null;
}

export interface PageLessonData {
  page: {
    _id: string;
    pageNumber: number;
    width: number;
    height: number;
    imageUrl: string | null;
    thumbnailUrl: string | null;
  };
  audio: {
    audioUrl: string | null;
    duration: number;
    segmentTimings: { segmentId: string; start: number; end: number }[];
  } | null;
  explanation: {
    pageSummary: string;
    teachingGoal: string | null;
    narrationSegments: { id: string; text: string }[];
  } | null;
  overlays: TimedOverlay[];
  sceneActions: SceneActionRecord[];
  targets: PageTarget[];
  quiz: {
    _id: string;
    question: string;
    type: string;
    choices: unknown[];
    answer: string;
    explanation: string;
  } | null;
}

export interface SceneLessonData {
  scene: {
    _id: string;
    type: string;
    order: number;
    title: string;
    objective: string;
    sourcePageNumbers: number[];
    content: Record<string, unknown>;
  };
  sceneActions: SceneActionRecord[];
  widget: {
    _id: string;
    widgetType: string;
    title: string;
    summary: string | null;
    html: string;
    outline: Record<string, unknown> | null;
    fallbackQuizId: string | null;
  } | null;
  quizzes: {
    _id: string;
    question: string;
    type: string;
    choices: unknown[];
    answer: string;
    explanation: string;
  }[];
  whiteboardSnapshot: Record<string, unknown> | null;
}

export function ScenePlayer(props: ScenePlayerProps) {
  const {
    scene,
    chapters,
    onSelectChapter,
    pageLessonData,
    sceneLessonData,
    pdfSize,
    onPdfSize,
    debugOverlays,
    onDebugOverlaysChange,
    playbackRate,
    onRateChange,
    onPrev,
    onNext,
    hasPrev,
    hasNext,
    onComplete,
    onProgress,
    fileUrl,
    isCurrentScenePending,
    isCurrentSceneFailed,
  } = props;

  // Tutor "pointing" interjection (Feature 1). When active for this page the
  // lesson pauses and the tutor walks through regions on the PDF.
  const {
    interjection,
    advancePoint,
    goToPoint,
    endInterjection,
    voiceActive,
    explainMode,
    setExplainMode,
    askAboutTarget,
    activeSketch,
    advanceSketchStep,
    goToSketchStep,
    endSketch,
    startSketch,
    setVoiceActive,
  } = useLessonInteraction();
  const interjectionActive =
    !!interjection &&
    scene.type === "pdf_page" &&
    (scene.pageNumber ?? null) === interjection.pageNumber;
  // The lesson yields the floor whenever the tutor is pointing, the learner is
  // talking to it (mic / voice answer in flight), or a worked explanation is
  // being written out on the board.
  const tutorHoldsFloor = interjectionActive || voiceActive || !!activeSketch;
  const pausedForInterjectionRef = useRef(false);
  // Plays the tutor's per-point voice clips during a pointing walkthrough.
  const tutorAudioRef = useRef<HTMLAudioElement | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  // Hidden element used only to warm the HTTP cache for the next speech clip.
  const prefetchAudioRef = useRef<HTMLAudioElement | null>(null);
  const widgetRef = useRef<InteractiveWidgetRendererHandle | null>(null);
  const engineRef = useRef<ActionEngine | null>(null);
  const audioOwnerRef = useRef<ActionEngine | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const fullscreenTargetRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState(720);
  const [stageHeight, setStageHeight] = useState<number | null>(null);
  // Aspect ratio (h/w) used to size the *stage container*. We lock this on
  // the first PDF size we ever see so swapping between chapters (which can
  // have slightly different page dimensions) and between pdf_page / quiz /
  // visualization scenes doesn't shift the stage height up and down.
  const [lockedAspectRatio, setLockedAspectRatio] = useState<number | null>(
    null,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  // YouTube-style auto-hide for the player overlay. Visible while the user
  // moves the pointer; fades out shortly after motion stops while playing,
  // and also hides shortly after the pointer leaves the viewer area.
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimeoutRef = useRef<number | null>(null);
  const pointerInsideRef = useRef(false);
  // Persistent audio settings. Read once on mount via a lazy initializer
  // so we don't mutate state inside an effect.
  const [volume, setVolumeState] = useState<number>(() => {
    if (typeof window === "undefined") return 1;
    try {
      const stored = window.localStorage.getItem("lesson-player:audio");
      if (!stored) return 1;
      const parsed = JSON.parse(stored) as { volume?: number };
      if (typeof parsed.volume === "number") {
        return Math.max(0, Math.min(1, parsed.volume));
      }
    } catch {
      /* noop */
    }
    return 1;
  });
  const [muted, setMutedState] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      const stored = window.localStorage.getItem("lesson-player:audio");
      if (!stored) return false;
      const parsed = JSON.parse(stored) as { muted?: boolean };
      return parsed.muted === true;
    } catch {
      /* noop */
    }
    return false;
  });

  // Track native fullscreen state so the toggle stays in sync if the user
  // exits with Esc, F11, or another mechanism.
  useEffect(() => {
    const handler = () => {
      setIsFullscreen(
        typeof document !== "undefined" && !!document.fullscreenElement,
      );
    };
    document.addEventListener("fullscreenchange", handler);
    return () => document.removeEventListener("fullscreenchange", handler);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const target = fullscreenTargetRef.current;
    if (!target) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void target.requestFullscreen().catch(() => {});
    }
  }, []);

  // Measure available width (and height when fullscreen) for the PDF stage so
  // the canvas always fits its container.
  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      // The stage now spans the full container width (no inner padding).
      const next = Math.max(280, Math.floor(rect.width));
      setStageWidth(next);
      // Constrain by height when fullscreen so the PDF can fit-to-height
      // instead of forcing the user to scroll.
      const inFullscreen =
        typeof document !== "undefined" &&
        !!document.fullscreenElement &&
        document.fullscreenElement.contains(element);
      if (inFullscreen) {
        setStageHeight(Math.max(240, Math.floor(rect.height)));
      } else {
        setStageHeight(null);
      }
    };
    measure();
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [isFullscreen]);

  // ScenePlayer stays mounted across scene changes so the PDF document can be
  // reused. Tag snapshots by scene so stale overlays/audio UI never leak forward.
  const [snapshotState, setSnapshotState] = useState<{
    sceneId: string;
    snapshot: EngineSnapshot;
  } | null>(null);
  const [audioClock, setAudioClock] = useState<{
    sceneId: string;
    actionId: string;
    currentTime: number;
    audioStart: number;
  } | null>(null);
  const [playbackError, setPlaybackError] = useState<{
    sceneId: string;
    message: string;
  } | null>(null);
  const currentAudioStopRef = useRef<number | null>(null);
  const currentAudioStartRef = useRef(0);

  // Actions for this scene - different source depending on scene type.
  const sceneActions: SceneActionRecord[] = useMemo(() => {
    if (scene.type === "pdf_page" && pageLessonData) {
      return pageLessonData.sceneActions;
    }
    if (scene.type !== "pdf_page" && sceneLessonData) {
      return sceneLessonData.sceneActions;
    }
    return [];
  }, [scene.type, pageLessonData, sceneLessonData]);

  // A content signature of the actions. Stable while the actions haven't
  // actually changed, even if Convex hands us a new array reference (which
  // happens whenever any unrelated row in the document updates — e.g. when a
  // background page finishes generating). Without this the engine setup
  // effect would tear down and rebuild the engine on every reactive update,
  // restarting whatever the user is watching.
  const sceneActionsKey = useMemo(
    () =>
      sceneActions.length === 0
        ? ""
        : sceneActions
            .map(
              (a) =>
                `${a.actionId}|${a.order}|${a.actionType}|${a.audioUrl ?? ""}|${
                  a.audioScope ?? ""
                }|${a.start ?? ""}|${a.end ?? ""}|${a.duration ?? ""}|${
                  a.text ?? ""
                }|${a.targetKey ?? ""}|${(a.targetKeys ?? []).join(",")}`,
            )
            .join(";"),
    [sceneActions],
  );
  // Always-fresh handle to the latest actions so the engine constructor uses
  // up-to-date data when it does need to rebuild.
  const sceneActionsRef = useRef(sceneActions);
  useEffect(() => {
    sceneActionsRef.current = sceneActions;
  }, [sceneActions]);

  const transcript = useMemo(
    () => buildSceneTranscript(sceneActions),
    [sceneActions],
  );

  const targets: PageTarget[] = useMemo(
    () => pageLessonData?.targets ?? [],
    [pageLessonData],
  );
  const snapshot =
    sceneActions.length > 0 && snapshotState?.sceneId === scene._id
      ? snapshotState.snapshot
      : null;

  // Compute current speech-driven elapsed time for transcript highlight.
  const currentTime = useMemo(() => {
    if (!snapshot) return 0;
    if (snapshot.status === "complete") {
      return transcript.timings.at(-1)?.end ?? 0;
    }
    if (!snapshot.currentSpeechActionId) return 0;
    const timing = transcript.timings.find(
      (t) => t.segmentId === snapshot.currentSpeechActionId,
    );
    if (!timing) return 0;
    if (
      audioClock &&
      audioClock.sceneId === scene._id &&
      audioClock.actionId === snapshot.currentSpeechActionId
    ) {
      // Use the *segment's* base audio start (the natural start of this
      // speech action in the audio file), not `audioClock.audioStart`. After
      // a mid-segment seek the latter equals the seeked-into position, which
      // would make the displayed time stick at timing.start until the audio
      // catches up to the seek + 5s. Looking up the action's stored
      // audioStart gives us the absolute mapping from audio.currentTime back
      // to chapter time and keeps the scrubber and time readout accurate
      // immediately after a seek.
      const action = sceneActions.find(
        (a) => a.actionId === snapshot.currentSpeechActionId,
      );
      const segmentBaseAudioStart =
        typeof action?.action.audioStart === "number"
          ? (action.action.audioStart as number)
          : audioClock.audioStart;
      const elapsedInSegment = Math.max(
        0,
        audioClock.currentTime - segmentBaseAudioStart,
      );
      const segmentDuration = Math.max(0, timing.end - timing.start);
      return Math.min(timing.end, timing.start + Math.min(segmentDuration, elapsedInSegment));
    }
    return timing.start;
  }, [audioClock, scene._id, snapshot, transcript.timings, sceneActions]);

  // Stable refs for parent callbacks. The engine should not be torn down
  // just because the parent re-rendered with new closures (e.g. handleComplete
  // changes whenever readiness updates).
  const onProgressRef = useRef(onProgress);
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onProgressRef.current = onProgress;
  }, [onProgress]);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  // ---- Engine lifecycle ----
  useEffect(() => {
    currentAudioStopRef.current = null;
    currentAudioStartRef.current = 0;
    const actions = sceneActionsRef.current;
    if (actions.length === 0) {
      engineRef.current?.destroy();
      engineRef.current = null;
      return;
    }

    const engine = new ActionEngine(actions, {
      onSnapshot: (snap) => {
        setSnapshotState({ sceneId: scene._id, snapshot: snap });
        onProgressRef.current(snap);
      },
      playAudio: async ({
        audioUrl,
        actionId,
        audioStartSeconds,
        audioEndSeconds,
        rate,
      }) => {
        const audio = audioRef.current;
        if (!audio) throw new Error("Audio element unavailable.");
        audio.pause();
        const isNewSource = audio.getAttribute("src") !== audioUrl;
        if (isNewSource) {
          audio.src = audioUrl;
          audio.load();
        }
        audio.playbackRate = rate;
        const startSec = Math.max(0, audioStartSeconds);
        const stopAt = audioEndSeconds > audioStartSeconds ? audioEndSeconds : null;
        currentAudioStopRef.current = stopAt;
        currentAudioStartRef.current = startSec;
        audioOwnerRef.current = engine;
        setAudioClock({
          sceneId: scene._id,
          actionId,
          currentTime: startSec,
          audioStart: startSec,
        });

        // Warm the HTTP cache for the next speech clip while this one plays so
        // the gap between beats stays tight. Per-action audio means each beat
        // is its own file; without this the next beat would block on a fetch.
        const allActions = sceneActionsRef.current;
        const currentIdx = allActions.findIndex((a) => a.actionId === actionId);
        if (currentIdx >= 0) {
          const nextSpeech = allActions
            .slice(currentIdx + 1)
            .find((a) => a.actionType === "speech" && a.audioUrl);
          const prefetch = prefetchAudioRef.current;
          if (
            nextSpeech?.audioUrl &&
            prefetch &&
            prefetch.getAttribute("src") !== nextSpeech.audioUrl
          ) {
            prefetch.src = nextSpeech.audioUrl;
            prefetch.load();
          }
        }

        // Helper that waits for the audio to be seekable / ready before
        // setting currentTime — Chrome silently ignores currentTime on a
        // freshly-loaded source, which makes us start from 0.
        const seekTo = (sec: number) => {
          if (!Number.isFinite(sec) || sec <= 0) return;
          try {
            audio.currentTime = sec;
          } catch {
            /* setter throws on unseekable streams; ignore */
          }
        };
        if (isNewSource && audio.readyState < 1 /* HAVE_METADATA */) {
          // Defer the seek until metadata arrives. We still call play()
          // first so the autoplay grant is applied immediately.
          const onLoadedMeta = () => {
            audio.removeEventListener("loadedmetadata", onLoadedMeta);
            if (audioOwnerRef.current === engine) seekTo(startSec);
          };
          audio.addEventListener("loadedmetadata", onLoadedMeta);
        } else {
          seekTo(startSec);
        }

        try {
          await audio.play();
        } catch (err) {
          // Re-check ownership: if the user has already moved on (rapid
          // scrub or chapter switch), the play() rejection is just the
          // browser interrupting the old request. Don't surface that.
          if (audioOwnerRef.current !== engine) return;
          if (isPlayInterruptedError(err)) {
            // AbortError — ignored by browsers like YouTube too.
            return;
          }
          if (isAutoplayBlockedError(err)) {
            // The browser is gating autoplay on user gesture. Roll the
            // engine back to a paused state so the next user click can
            // resume from here.
            throw new Error(
              "Click play to start narration (browser autoplay is blocked).",
            );
          }
          throw new Error(
            err instanceof Error && err.message
              ? `Audio play failed: ${err.message}`
              : "Audio play failed.",
          );
        }
      },
      stopAudio: () => {
        const audio = audioRef.current;
        currentAudioStopRef.current = null;
        currentAudioStartRef.current = 0;
        setAudioClock(null);
        if (audioOwnerRef.current === engine) {
          audioOwnerRef.current = null;
        }
        if (!audio) return;
        audio.pause();
        audio.currentTime = 0;
        audio.removeAttribute("src");
        audio.load();
      },
      postWidgetMessage: (message: WidgetMessage) => {
        widgetRef.current?.postMessage(message);
      },
      onError: (message: string) => {
        setPlaybackError({ sceneId: scene._id, message });
      },
      onComplete: () => {
        onCompleteRef.current();
      },
    });
    engine.setPlaybackRate(playbackRate);
    engineRef.current = engine;

    return () => {
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
    };
    // We intentionally key on (scene id, action content signature). Reference
    // changes from unrelated background updates must not restart playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene._id, sceneActionsKey]);

  // Apply the user's volume / mute preference to the audio element. This
  // also covers the case where the engine just swapped the audio source.
  useEffect(() => {
    const clampedVolume = Math.max(0, Math.min(1, volume));
    const audio = audioRef.current;
    if (audio) {
      audio.volume = clampedVolume;
      audio.muted = muted;
    }
    // The tutor's voice clips honour the same volume/mute as the lesson.
    const tutorAudio = tutorAudioRef.current;
    if (tutorAudio) {
      tutorAudio.volume = clampedVolume;
      tutorAudio.muted = muted;
    }
  }, [volume, muted, scene._id]);

  const persistAudioSettings = useCallback(
    (next: { volume: number; muted: boolean }) => {
      if (typeof window === "undefined") return;
      try {
        window.localStorage.setItem(
          "lesson-player:audio",
          JSON.stringify(next),
        );
      } catch {
        /* noop */
      }
    },
    [],
  );

  const handleVolumeChange = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(1, next));
      setVolumeState(clamped);
      // Adjusting the slider should also unmute (YouTube parity).
      if (clamped > 0 && muted) setMutedState(false);
      persistAudioSettings({ volume: clamped, muted: clamped === 0 });
    },
    [muted, persistAudioSettings],
  );

  const handleMuteToggle = useCallback(() => {
    setMutedState((prev) => {
      const next = !prev;
      persistAudioSettings({ volume, muted: next });
      return next;
    });
  }, [volume, persistAudioSettings]);

  useEffect(() => {
    engineRef.current?.setPlaybackRate(playbackRate);
  }, [playbackRate]);

  // ---- PlayerControls handlers ----
  const handlePlayPause = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const status = engine.getStatus();
    if (status === "playing") {
      engine.pause();
    } else if (status === "paused") {
      void engine.resume();
    } else if (status === "idle" || status === "complete") {
      void engine.play();
    }
  }, []);

  const handlePrev = useCallback(() => {
    onPrev();
  }, [onPrev]);

  const handleNext = useCallback(() => {
    onNext();
  }, [onNext]);

  const handleReplay = useCallback(() => {
    void engineRef.current?.restart();
  }, []);

  // Feature 3: clicking a page region (in explain mode) asks the tutor about it.
  const handleSelectTarget = useCallback(
    (target: PageTarget) => {
      askAboutTarget({
        targetKey: target.targetKey,
        label: target.label,
        kind: target.kind,
        text: target.text,
        pageNumber: scene.pageNumber ?? 1,
      });
    },
    [askAboutTarget, scene.pageNumber],
  );

  // Lesson-level "work it out on the board": derive/draw this page's key idea.
  const requestSketch = useAction(api.sketchActions.requestSketch);
  const [requestingSketch, setRequestingSketch] = useState(false);
  const handleWorkOutPage = useCallback(async () => {
    if (requestingSketch || scene.type !== "pdf_page") return;
    setRequestingSketch(true);
    setVoiceActive(true); // pause the lesson while we work it out
    try {
      const sketch = await requestSketch({
        documentId: props.documentId,
        currentPageNumber: scene.pageNumber ?? 1,
        question:
          "Explain the key idea on this page on the board — derive any formula, " +
          "or draw the main concept, process, or relationship step by step.",
      });
      if (sketch && sketch.board.steps.length > 0) startSketch(sketch);
    } catch {
      /* surfaced as no-op; floor released below */
    } finally {
      setRequestingSketch(false);
      setVoiceActive(false);
    }
  }, [
    requestingSketch,
    scene.type,
    scene.pageNumber,
    props.documentId,
    requestSketch,
    setVoiceActive,
    startSketch,
  ]);

  const handleSeekToTime = useCallback((timeSec: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    void engine.seekToCumulativeTime(timeSec);
  }, []);

  // Deep-link seek: when the user clicks on a non-current chapter segment in
  // the timeline, we want playback to land at the clicked position rather
  // than at the start. Since switching chapters tears down the engine and
  // rebuilds it with the new scene's actions, we stash the pending seek and
  // apply it once the engine is ready.
  const pendingSeekRef = useRef<{
    sceneId: string;
    timeSec: number;
  } | null>(null);

  const handleSelectChapter = useCallback(
    (sceneId: string, seekSec?: number) => {
      if (typeof seekSec === "number" && Number.isFinite(seekSec)) {
        pendingSeekRef.current = { sceneId, timeSec: Math.max(0, seekSec) };
      } else {
        pendingSeekRef.current = null;
      }
      onSelectChapter(sceneId, seekSec);
    },
    [onSelectChapter],
  );

  // ---- Audio element callbacks ----
  const handleAudioEnded = useCallback(() => {
    if (!engineRef.current || audioOwnerRef.current !== engineRef.current) {
      return;
    }
    audioOwnerRef.current = null;
    currentAudioStopRef.current = null;
    currentAudioStartRef.current = 0;
    setAudioClock(null);
    void engineRef.current?.notifySpeechEnded();
  }, []);

  const handleAudioError = useCallback(() => {
    if (!engineRef.current || audioOwnerRef.current !== engineRef.current) {
      return;
    }
    audioOwnerRef.current = null;
    currentAudioStopRef.current = null;
    setAudioClock(null);
    void engineRef.current?.notifySpeechFailed(
      "Audio playback failed. Regenerate this lesson scene.",
    );
  }, []);

  // ---- Auto-start playback when a scene loads ----
  useEffect(() => {
    if (sceneActionsKey === "") return;
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.getStatus() === "idle") {
      const timer = setTimeout(() => {
        if (engineRef.current !== engine) return;
        // If the user landed on this scene by clicking somewhere on its
        // timeline segment, honour that seek instead of starting from 0.
        const pending = pendingSeekRef.current;
        if (pending && pending.sceneId === scene._id) {
          pendingSeekRef.current = null;
          void engine.seekToCumulativeTime(pending.timeSec);
        } else {
          void engine.play();
        }
      }, 200);
      return () => clearTimeout(timer);
    }
  }, [sceneActionsKey, scene._id]);

  // ---- Tutor interjection lifecycle (Feature 1 + 2) ----
  // Pause the lesson while the tutor holds the floor (pointing or listening);
  // resume exactly where we paused once it lets go. We only resume an engine we
  // ourselves paused.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (tutorHoldsFloor) {
      if (engine.getStatus() === "playing") {
        engine.pause();
        pausedForInterjectionRef.current = true;
      }
    } else if (pausedForInterjectionRef.current) {
      pausedForInterjectionRef.current = false;
      void engine.resume();
    }
  }, [tutorHoldsFloor]);

  // If the walkthrough no longer matches what's on screen (the learner moved to
  // another page/scene), end it so it can't point at the wrong page.
  useEffect(() => {
    if (interjection && !interjectionActive) endInterjection();
  }, [interjection, interjectionActive, endInterjection]);

  // Drive the walkthrough: if the active point has a voice clip, play it and
  // advance when it ends (the tutor "speaks then moves on"); otherwise fall
  // back to read-time pacing. The learner can still step with the controls.
  useEffect(() => {
    if (!interjectionActive || !interjection) return;
    const point = interjection.points[interjection.activeIndex];
    if (!point) return;

    let cancelled = false;
    let readTimer: number | null = null;

    const startReadTimer = () => {
      const words = point.say.trim().split(/\s+/).filter(Boolean).length;
      const readMs = Math.max(2800, (words / 2.6) * 1000 + 900);
      readTimer = window.setTimeout(() => {
        if (!cancelled) advancePoint();
      }, readMs);
    };

    const audioEl = tutorAudioRef.current;
    if (point.audioUrl && audioEl) {
      const onEnded = () => {
        if (!cancelled) advancePoint();
      };
      audioEl.src = point.audioUrl;
      audioEl.currentTime = 0;
      audioEl.addEventListener("ended", onEnded);
      void audioEl.play().catch(() => {
        // Autoplay blocked or load error → fall back to read-time pacing.
        if (!cancelled) startReadTimer();
      });
      return () => {
        cancelled = true;
        audioEl.removeEventListener("ended", onEnded);
        audioEl.pause();
        if (readTimer !== null) window.clearTimeout(readTimer);
      };
    }

    startReadTimer();
    return () => {
      cancelled = true;
      if (readTimer !== null) window.clearTimeout(readTimer);
    };
  }, [interjectionActive, interjection, advancePoint]);

  // ---- Render scene-specific content ----
  const status = snapshot?.status ?? "idle";
  const isPlaying = status === "playing";

  // YouTube-style: keep controls visible while the user is interacting,
  // hide them after ~2.5s of no motion while playing. When the pointer
  // leaves the viewer entirely, hide them after a slightly longer grace
  // period regardless of play state (matches YouTube's behavior).
  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimeoutRef.current !== null) {
      window.clearTimeout(hideTimeoutRef.current);
      hideTimeoutRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(
    (delayMs = 2500) => {
      if (hideTimeoutRef.current !== null) {
        window.clearTimeout(hideTimeoutRef.current);
      }
      hideTimeoutRef.current = window.setTimeout(() => {
        setControlsVisible(false);
        hideTimeoutRef.current = null;
      }, delayMs);
    },
    [],
  );

  useEffect(() => {
    // Schedule auto-hide whenever the play state changes. Effects can't
    // synchronously update state, so we rely on scheduleHide for both
    // playing and idle paths and let the user's pointer activity reset it.
    if (isPlaying) {
      scheduleHide(2500);
    }
    return () => {
      if (hideTimeoutRef.current !== null) {
        window.clearTimeout(hideTimeoutRef.current);
        hideTimeoutRef.current = null;
      }
    };
  }, [isPlaying, scheduleHide]);

  const handleViewerActivity = useCallback(() => {
    pointerInsideRef.current = true;
    showControls();
    if (isPlaying) scheduleHide(2500);
  }, [showControls, scheduleHide, isPlaying]);

  const handleViewerLeave = useCallback(() => {
    pointerInsideRef.current = false;
    // Hide regardless of play state when the pointer leaves the viewer area,
    // matching YouTube — a short grace period avoids flickering when the
    // pointer briefly crosses popovers/borders.
    scheduleHide(1500);
  }, [scheduleHide]);

  // Toggle play when clicking on the viewer surface (but not on controls).
  const handleViewerClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement;
      // Ignore clicks that originated from any interactive control.
      if (target.closest('[data-player-controls="true"]')) return;
      if (target.closest("button, a, input, select, textarea, [role='slider']"))
        return;
      handlePlayPause();
    },
    [handlePlayPause],
  );

  // Keyboard shortcuts. We split them into two groups:
  // - "Always-on" shortcuts (Space/k for play, f for fullscreen, m for mute)
  //   are active whenever the lesson player is in fullscreen OR the cursor is
  //   inside the viewer. We never intercept them while the user is typing in
  //   an input/textarea/contentEditable so the chat panel still works.
  // - Arrow keys (←/→ seek, ↑/↓ volume) only fire when the pointer is over
  //   the viewer or in fullscreen, otherwise the page's normal scroll
  //   behaviour stays intact.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      // The chaptered timeline already handles ←/→/Home/End locally when it
      // has DOM focus. Skip those keys here so we don't double-seek.
      if (
        target &&
        target.getAttribute("role") === "slider" &&
        (e.key === "ArrowLeft" ||
          e.key === "ArrowRight" ||
          e.key === "Home" ||
          e.key === "End")
      ) {
        return;
      }

      const inViewer = isFullscreen || pointerInsideRef.current;
      if (!inViewer) return;

      const key = e.key;
      const lowerKey = key.toLowerCase();

      // Play / Pause
      if (key === " " || lowerKey === "k") {
        e.preventDefault();
        handlePlayPause();
        showControls();
        if (isPlaying) scheduleHide();
        return;
      }

      // Fullscreen
      if (lowerKey === "f") {
        e.preventDefault();
        toggleFullscreen();
        return;
      }

      // Mute
      if (lowerKey === "m") {
        e.preventDefault();
        handleMuteToggle();
        showControls();
        return;
      }

      // Seek backward / forward across the entire lesson timeline. Within
      // the current chapter we seek the engine directly; if the requested
      // time spills past the chapter's start or end, we switch to the
      // adjacent chapter and pass the residual time into it.
      const seekRelative = (deltaSec: number) => {
        const sceneDuration = transcript.timings.at(-1)?.end ?? 0;
        const target = currentTime + deltaSec;
        if (target < 0) {
          const idx = chapters.findIndex((ch) => ch._id === scene._id);
          if (idx > 0) {
            const prev = chapters[idx - 1];
            const prevDur = prev.durationSec ?? 0;
            const seekTo = Math.max(0, prevDur + target); // target is negative
            handleSelectChapter(prev._id, seekTo);
          } else {
            handleSeekToTime(0);
          }
          return;
        }
        if (sceneDuration > 0 && target > sceneDuration) {
          const idx = chapters.findIndex((ch) => ch._id === scene._id);
          if (idx >= 0 && idx < chapters.length - 1) {
            const next = chapters[idx + 1];
            const nextDur = next.durationSec ?? 0;
            const overflow = Math.max(0, target - sceneDuration);
            const seekTo = nextDur > 0 ? Math.min(nextDur, overflow) : 0;
            handleSelectChapter(next._id, seekTo);
          } else {
            handleSeekToTime(sceneDuration);
          }
          return;
        }
        handleSeekToTime(Math.max(0, target));
      };

      if (key === "ArrowLeft" || lowerKey === "j") {
        e.preventDefault();
        const step = lowerKey === "j" ? 10 : 5;
        seekRelative(-step);
        showControls();
        if (isPlaying) scheduleHide();
        return;
      }
      if (key === "ArrowRight" || lowerKey === "l") {
        e.preventDefault();
        const step = lowerKey === "l" ? 10 : 5;
        seekRelative(step);
        showControls();
        if (isPlaying) scheduleHide();
        return;
      }

      // Volume up / down (5% steps)
      if (key === "ArrowUp") {
        e.preventDefault();
        handleVolumeChange(Math.min(1, (muted ? 0 : volume) + 0.05));
        showControls();
        return;
      }
      if (key === "ArrowDown") {
        e.preventDefault();
        handleVolumeChange(Math.max(0, (muted ? 0 : volume) - 0.05));
        showControls();
        return;
      }

      // Previous / Next chapter
      if (key === "PageUp" || (e.shiftKey && key === "ArrowLeft")) {
        e.preventDefault();
        handlePrev();
        return;
      }
      if (key === "PageDown" || (e.shiftKey && key === "ArrowRight")) {
        e.preventDefault();
        handleNext();
        return;
      }

      // Number keys: jump to N×10% of the current chapter (YouTube parity)
      if (/^[0-9]$/.test(key)) {
        const sceneDuration = transcript.timings.at(-1)?.end ?? 0;
        if (sceneDuration > 0) {
          e.preventDefault();
          const pct = Number(key) / 10;
          handleSeekToTime(pct * sceneDuration);
          showControls();
          if (isPlaying) scheduleHide();
        }
        return;
      }

      // Restart current chapter
      if (lowerKey === "r") {
        e.preventDefault();
        handleReplay();
        showControls();
        return;
      }

      // Playback speed up / down (use ">" / "<" — i.e. shift + . / ,)
      if (key === ">" || key === ".") {
        e.preventDefault();
        const next = Math.min(2, Math.round((playbackRate + 0.25) * 100) / 100);
        onRateChange(next);
        showControls();
        return;
      }
      if (key === "<" || key === ",") {
        e.preventDefault();
        const next = Math.max(0.25, Math.round((playbackRate - 0.25) * 100) / 100);
        onRateChange(next);
        showControls();
        return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isFullscreen,
    handlePlayPause,
    toggleFullscreen,
    handleMuteToggle,
    handleSeekToTime,
    handleSelectChapter,
    handleVolumeChange,
    handlePrev,
    handleNext,
    handleReplay,
    showControls,
    scheduleHide,
    isPlaying,
    currentTime,
    transcript.timings,
    chapters,
    scene._id,
    volume,
    muted,
    playbackRate,
    onRateChange,
  ]);
  const sourcePdfSize =
    scene.type === "pdf_page" && pageLessonData?.page
      ? { w: pageLessonData.page.width, h: pageLessonData.page.height }
      : pdfSize;

  // Lock the stage aspect ratio to whatever PDF page we see *first*. Pages
  // in the same document tend to share a master orientation, so this gives
  // a stable container height for the entire lesson and avoids the player
  // jumping in size when chapters change or activity scenes mount.
  // We set this during render (not in an effect) using the standard
  // "derive state from props" pattern so the very first render with a
  // known size already produces the locked ratio without an extra cycle.
  if (
    lockedAspectRatio === null &&
    sourcePdfSize &&
    sourcePdfSize.w > 0 &&
    sourcePdfSize.h > 0
  ) {
    setLockedAspectRatio(sourcePdfSize.h / sourcePdfSize.w);
  }

  // The stage container always uses the locked aspect ratio (falling back to
  // the current page or US-letter if we have nothing yet). The actual PDF
  // page is letterboxed inside if its real aspect ratio differs.
  const stageAspectRatio =
    lockedAspectRatio ??
    (sourcePdfSize ? sourcePdfSize.h / sourcePdfSize.w : 1.414);
  const pdfAspectRatio = sourcePdfSize
    ? sourcePdfSize.h / sourcePdfSize.w
    : stageAspectRatio;

  // Stage box size in px. In windowed mode it's purely aspect-ratio driven.
  // In fullscreen we also clamp by available height so the PDF can fit-to-
  // height instead of forcing the user to scroll.
  const stageBoxWidth = stageWidth;
  let stageBoxHeight = Math.round(stageAspectRatio * stageWidth);
  if (isFullscreen && stageHeight !== null && stageBoxHeight > stageHeight) {
    stageBoxHeight = stageHeight;
  }

  // The actual PDF page rendered inside the stage. Fits to width by default;
  // shrinks to fit height (letterboxed) if its real aspect ratio is taller
  // than the stage.
  let pageWidth = stageBoxWidth;
  let pageHeight = Math.round(pdfAspectRatio * stageBoxWidth);
  if (pageHeight > stageBoxHeight) {
    pageHeight = stageBoxHeight;
    pageWidth = Math.round(pageHeight / pdfAspectRatio);
  }

  const overlays = snapshot?.overlays ?? EMPTY_OVERLAYS;
  // While the tutor is pointing, the stage shows a spotlight + callout for the
  // active point instead of the (paused) lesson's overlays.
  const interjectionOverlays = useMemo<TimedOverlay[]>(() => {
    if (!interjectionActive || !interjection) return EMPTY_OVERLAYS;
    const point = interjection.points[interjection.activeIndex];
    if (!point) return EMPTY_OVERLAYS;
    // Only a spotlight on the page — the tutor's words show as a bottom
    // caption (below) rather than a card pinned over the PDF.
    return [
      {
        id: `tutor_spotlight_${interjection.activeIndex}`,
        overlayType: "spotlight",
        start: 0,
        end: 1e9,
        targetBlockKeys: [point.targetId],
      },
    ];
  }, [interjectionActive, interjection]);
  // ------ Mid-beat focus walk ------
  // When one spoken beat mentions several items, a laser strolls across them
  // in order while the sentence unfolds — the clip's time window is split
  // evenly among the beat's targets. Window 0 belongs to the spotlighted
  // primary target (no laser); from window 1 on, the laser travels to each
  // further item like a teacher's pen moving as they talk.
  const walkTargetKey = useMemo(() => {
    if (interjectionActive || !snapshot?.currentSpeechActionId) return null;
    const action = sceneActions.find(
      (item) => item.actionId === snapshot.currentSpeechActionId,
    );
    const keys = [...new Set(action?.targetKeys ?? [])];
    if (keys.length < 2) return null;
    const timing = transcript.timings.find(
      (t) => t.segmentId === snapshot.currentSpeechActionId,
    );
    if (!timing || timing.end <= timing.start) return null;
    const progress = (currentTime - timing.start) / (timing.end - timing.start);
    const index = Math.min(
      keys.length - 1,
      Math.max(0, Math.floor(progress * keys.length)),
    );
    return index > 0 ? keys[index] : null;
  }, [
    interjectionActive,
    snapshot,
    sceneActions,
    transcript.timings,
    currentTime,
  ]);
  const stageOverlays = useMemo<TimedOverlay[]>(() => {
    if (interjectionActive) return interjectionOverlays;
    if (!walkTargetKey) return overlays;
    return [
      ...overlays,
      {
        id: "beat_walk_laser",
        overlayType: "laser",
        start: 0,
        end: 1e9,
        targetBlockKeys: [walkTargetKey],
      },
    ];
  }, [interjectionActive, interjectionOverlays, overlays, walkTargetKey]);

  // ------ Camera lean-in ------
  // Like a teacher leaning toward the board: when the narration focuses on a
  // small item (a formula, one bullet), the page gently zooms toward it and
  // eases back out for big-picture beats. Disabled while the learner is
  // exploring (explain mode), in overlay debug, or when the sketch board is up.
  const cameraFocusKey = useMemo(() => {
    if (debugOverlays || explainMode || activeSketch) return null;
    if (interjectionActive) {
      if (!interjection) return null;
      return interjection.points[interjection.activeIndex]?.targetId ?? null;
    }
    // While the mid-beat walk is out on a later item, the camera follows the
    // laser, then it follows the beat's primary target otherwise.
    if (walkTargetKey) return walkTargetKey;
    if (!snapshot?.currentSpeechActionId) return null;
    const action = sceneActions.find(
      (item) => item.actionId === snapshot.currentSpeechActionId,
    );
    return action?.targetKeys?.[0] ?? null;
  }, [
    debugOverlays,
    explainMode,
    activeSketch,
    interjectionActive,
    interjection,
    walkTargetKey,
    snapshot,
    sceneActions,
  ]);
  const camera = useMemo(() => {
    if (!cameraFocusKey) return IDENTITY_CAMERA;
    const target = targets.find((item) => item.targetKey === cameraFocusKey);
    // Headings get said, not leaned into; images are decoration unless the
    // model marked them as a real diagram.
    if (!target || target.kind === "heading" || target.kind === "image") {
      return IDENTITY_CAMERA;
    }
    const boost = stageOverlays.some(
      (overlay) =>
        overlay.overlayType === "zoom" &&
        (overlay.targetBlockKeys ?? [])[0] === cameraFocusKey,
    );
    return computeCameraTransform(target, pageWidth, pageHeight, boost);
  }, [cameraFocusKey, targets, stageOverlays, pageWidth, pageHeight]);

  const initialVisualizationState = useMemo(
    () => buildInitialVisualizationState(sceneActions),
    [sceneActions],
  );
  const visualizationState =
    snapshot?.visualization ?? initialVisualizationState;

  // Map pending quiz from snapshot to a real quiz object.
  const pendingQuiz = useMemo(() => {
    if (!snapshot?.pendingQuizId) return null;
    if (
      pageLessonData?.quiz &&
      pageLessonData.quiz._id === snapshot.pendingQuizId
    ) {
      return pageLessonData.quiz;
    }
    return (
      sceneLessonData?.quizzes.find((q) => q._id === snapshot.pendingQuizId) ??
      null
    );
  }, [snapshot, pageLessonData, sceneLessonData]);

  const firstAudioUrl =
    sceneActions.find((action) => action.actionType === "speech" && action.audioUrl)
      ?.audioUrl ?? null;
  const canPlayScene = sceneActions.some(
    (action) => action.actionType === "speech" && action.audioUrl,
  );

  return (
    <section className="flex flex-col gap-3">
      {isCurrentSceneFailed ? (
        <div className="flex items-start gap-2.5 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs leading-relaxed text-red-800">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <p>
            Page {scene.pageNumber} couldn&apos;t be analyzed. The lesson kept
            going on the other pages — use the chapter list to skip ahead, or
            reprocess from the document status page.
          </p>
        </div>
      ) : isCurrentScenePending ? (
        <div className="flex items-center gap-2.5 rounded-md border border-teal-200 bg-teal-50/70 px-3 py-2.5 text-xs leading-relaxed text-teal-900">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-teal-700" />
          <p>
            <span className="font-semibold">Preparing page {scene.pageNumber}…</span>{" "}
            We&apos;re still generating narration and overlays. The PDF is
            below; chapters that are ready are highlighted in the list.
          </p>
        </div>
      ) : null}

      {/* Scene canvas */}
      <div
        ref={fullscreenTargetRef}
        onMouseMove={handleViewerActivity}
        onMouseEnter={handleViewerActivity}
        onMouseLeave={handleViewerLeave}
        onClick={handleViewerClick}
        className={cn(
          "group/viewer relative",
          isFullscreen
            ? "flex h-full w-full items-center justify-center bg-slate-950 p-4 sm:p-6"
            : "cursor-pointer",
          isPlaying && !controlsVisible && "cursor-none",
        )}
      >
        {/* YouTube-style top gradient with chapter title. Only visible when
            the controls are visible — synced with the bottom bar. */}
        <div
          aria-hidden={!controlsVisible}
          className={cn(
            "pointer-events-none absolute inset-x-0 top-0 z-30 rounded-t-lg",
            "bg-gradient-to-b from-black/85 via-black/40 to-transparent",
            "px-4 pb-10 pt-3 text-white",
            "transition-opacity duration-200",
            controlsVisible ? "opacity-100" : "opacity-0",
            isFullscreen && "px-6 pt-4",
          )}
        >
          <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/70">
            Chapter {chapters.findIndex((c) => c._id === scene._id) + 1}
            {chapters.length > 0 && ` of ${chapters.length}`}
            {scene.pageNumber ? ` · Page ${scene.pageNumber}` : ""}
          </p>
          <h2 className="mt-0.5 truncate text-base font-semibold tracking-tight sm:text-lg">
            {scene.title}
          </h2>
          {scene.objective && (
            <p className="mt-0.5 line-clamp-2 max-w-3xl text-[12px] leading-relaxed text-white/75">
              {scene.objective}
            </p>
          )}
        </div>
        <div
          ref={stageRef}
          style={isFullscreen ? undefined : { height: stageBoxHeight }}
          className={cn(
            "relative w-full overflow-hidden rounded-lg border border-slate-200 bg-white",
            "flex items-center justify-center",
            isFullscreen &&
              "h-full max-w-[min(100%,1400px)] overflow-auto border-slate-800 bg-slate-900",
          )}
        >
          {scene.type === "pdf_page" && (
            <PdfPageSceneRenderer
              fileUrl={fileUrl}
              pageNumber={scene.pageNumber ?? 1}
              renderWidth={pageWidth}
              pageWidth={pageWidth}
              pageHeight={pageHeight}
              targets={targets}
              overlays={stageOverlays}
              currentTime={currentTime}
              debugOverlays={debugOverlays}
              onPdfSize={onPdfSize}
              interactive={explainMode && !interjectionActive}
              onSelectTarget={handleSelectTarget}
              camera={camera}
            />
          )}
          {(scene.type === "visualization" ||
            scene.type === "summary" ||
            scene.type === "whiteboard") && (
            <div className="flex h-full w-full items-center justify-center overflow-auto p-4">
              {visualizationState.config ? (
                <VisualizationScene
                  state={visualizationState}
                  width={stageWidth}
                />
              ) : (
                <ScenePlaceholder
                  title="Visualization"
                  description="This scene needs to be regenerated before it can play."
                />
              )}
            </div>
          )}
          {scene.type === "interactive" && sceneLessonData?.widget ? (
            <div className="flex h-full w-full items-center justify-center overflow-auto p-4">
              <InteractiveWidgetRenderer
                ref={widgetRef}
                html={sceneLessonData.widget.html}
                title={sceneLessonData.widget.title}
                summary={sceneLessonData.widget.summary}
              />
            </div>
          ) : scene.type === "interactive" ? (
            <div className="flex h-full w-full items-center justify-center p-4">
              <ScenePlaceholder
                title="Interactive widget"
                description="Press play to load the interactive widget."
              />
            </div>
          ) : null}
          {scene.type === "quiz" && (
            <div className="flex h-full w-full items-center justify-center overflow-auto p-4">
              {status === "waiting_for_quiz" && pendingQuiz ? (
                <div className="w-full max-w-2xl">
                  <QuizGateCard
                    quiz={pendingQuiz}
                    autoAdvanceAfterMs={6000}
                    onContinue={() => engineRef.current?.continueAfterWait()}
                  />
                </div>
              ) : status === "waiting_for_quiz" ? (
                <ScenePlaceholder
                  title="Quick check unavailable"
                  description="This quiz scene needs to be regenerated before it can continue."
                />
              ) : sceneLessonData?.quizzes[0] ? (
                <ScenePlaceholder
                  title="Quick check"
                  description="Listen to the prompt - the question will unlock when it is your turn to answer."
                />
              ) : (
                <p className="text-sm text-slate-500">
                  Quick check is being prepared.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Ask-about-this toggle (Feature 3). Lets the learner click a region
            on the page to ask the tutor about it. Both this and "Work it out"
            are live AI, so they're hidden in the explore-only demo. */}
        {GENERATION_ENABLED &&
          scene.type === "pdf_page" &&
          !interjectionActive &&
          !activeSketch &&
          (controlsVisible || explainMode) && (
            <div className="pointer-events-auto absolute bottom-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setExplainMode(!explainMode);
                }}
                aria-pressed={explainMode}
                title={
                  explainMode
                    ? "Click any region to ask about it"
                    : "Ask the tutor about a part of this page"
                }
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium shadow-lg backdrop-blur transition-colors",
                  explainMode
                    ? "border-teal-400 bg-teal-500 text-white"
                    : "border-slate-300 bg-white/95 text-slate-700 hover:bg-white",
                )}
              >
                <Crosshair className="h-3.5 w-3.5" />
                {explainMode ? "Click a region…" : "Ask about a part"}
              </button>
              {targets.some((target) =>
                ["formula", "definition", "example", "diagram", "key_point"].includes(
                  target.kind,
                ),
              ) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleWorkOutPage();
                  }}
                  disabled={requestingSketch}
                  title="Work the key idea out on the board"
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-700 shadow-lg backdrop-blur transition-colors hover:bg-white disabled:opacity-60"
                >
                  {requestingSketch ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PenLine className="h-3.5 w-3.5" />
                  )}
                  Work it out
                </button>
              )}
            </div>
          )}

        {/* Tutor pointing control strip — shown while a walkthrough is active. */}
        {interjectionActive && interjection && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="pointer-events-auto absolute left-1/2 top-3 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-teal-300 bg-white/95 px-2.5 py-1.5 text-xs shadow-lg backdrop-blur"
          >
            <span className="flex items-center gap-1.5 font-semibold text-teal-800">
              <MousePointerClick className="h-3.5 w-3.5" /> Tutor
            </span>
            <span className="tabular-nums text-slate-500">
              {interjection.activeIndex + 1}/{interjection.points.length}
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                aria-label="Previous point"
                disabled={interjection.activeIndex === 0}
                onClick={() => goToPoint(interjection.activeIndex - 1)}
                className="grid h-6 w-6 place-items-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Next point"
                onClick={() => advancePoint()}
                className="grid h-6 w-6 place-items-center rounded-full text-slate-600 transition-colors hover:bg-slate-100"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <button
              type="button"
              aria-label="Stop pointing"
              onClick={() => endInterjection()}
              className="grid h-6 w-6 place-items-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Tutor caption — the active point's words shown as a subtitle near
            the bottom of the viewer, not as a card pinned over the PDF. */}
        {interjectionActive &&
          interjection?.points[interjection.activeIndex]?.say && (
            <div className="pointer-events-none absolute inset-x-0 bottom-24 z-30 flex justify-center px-4 sm:px-8">
              <p className="max-w-2xl rounded-lg bg-slate-900/85 px-4 py-2 text-center text-sm leading-relaxed text-white shadow-lg backdrop-blur">
                {interjection.points[interjection.activeIndex].say}
              </p>
            </div>
          )}

        {/* Teaching board: a worked, step-by-step explanation written out in
            sync with narration. Takes over the viewer while active. */}
        {activeSketch && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-0 z-40 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm sm:p-8"
          >
            <SketchCanvas
              sketch={activeSketch.sketch}
              activeIndex={activeSketch.activeIndex}
              onAdvance={advanceSketchStep}
              onGoTo={goToSketchStep}
              onClose={endSketch}
              volume={volume}
              muted={muted}
            />
          </div>
        )}

        {/* YouTube-style overlay player controls. Lives inside the viewer
            container so it shows over the canvas (and also when fullscreen). */}
        <div
          data-player-controls="true"
          onClick={(e) => e.stopPropagation()}
          onMouseEnter={showControls}
          onMouseLeave={() => {
            // The pointer left the controls bar. If we're still inside the
            // viewer, fade after the standard idle delay; otherwise the
            // viewer's own onMouseLeave already scheduled a faster hide.
            if (pointerInsideRef.current) scheduleHide(2500);
          }}
        >
          <PlayerControls
            audioRef={audioRef}
            audioUrl={firstAudioUrl}
            duration={transcript.timings.at(-1)?.end ?? 0}
            currentTime={currentTime}
            isPlaying={isPlaying}
            playbackRate={playbackRate}
            onPlayPause={handlePlayPause}
            onSeek={(t) => handleSeekToTime(t)}
            onRateChange={onRateChange}
            sequenceComplete={status === "complete"}
            canPlay={canPlayScene}
            hasPrev={hasPrev}
            hasNext={hasNext}
            visible={controlsVisible}
            isFullscreen={isFullscreen}
            debug={debugOverlays}
            suppressNoAudioHint={scene.type === "quiz"}
            volume={volume}
            muted={muted}
            chapters={chapters.map((ch) => ({
              id: ch._id,
              title: ch.title,
              pageNumber: ch.pageNumber,
              durationSec: ch.durationSec,
              ready: ch.durationSec !== null,
            }))}
            currentChapterId={scene._id}
            chapterDisplayTitle={scene.title}
            onSelectChapter={handleSelectChapter}
            onPrev={handlePrev}
            onNext={handleNext}
            onReplay={handleReplay}
            onFullscreenToggle={toggleFullscreen}
            onDebugChange={onDebugOverlaysChange}
            onVolumeChange={handleVolumeChange}
            onMuteToggle={handleMuteToggle}
          />
        </div>
      </div>

      {playbackError?.sceneId === scene._id && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          {playbackError.message}
        </div>
      )}

      {/* Single audio element drives every speech action in the scene */}
      <audio
        ref={audioRef}
        preload="auto"
        onEnded={handleAudioEnded}
        onError={handleAudioError}
        onTimeUpdate={(e) => {
          const audio = e.target as HTMLAudioElement;
          setAudioClock((current) =>
            current
              ? {
                  ...current,
                  currentTime: audio.currentTime,
                  audioStart: currentAudioStartRef.current,
                }
              : current,
          );
          const stopAt = currentAudioStopRef.current;
          if (stopAt === null) return;
          if (audio.currentTime >= stopAt - 0.01) {
            audio.pause();
            handleAudioEnded();
          }
        }}
        hidden
      />

      {/* Prefetch-only element: warms the cache for the next speech clip and
          never plays. */}
      <audio ref={prefetchAudioRef} preload="auto" muted hidden />

      {/* Plays the tutor's per-point voice clips during a pointing walkthrough. */}
      <audio ref={tutorAudioRef} preload="auto" hidden />

      {status === "waiting_for_widget" && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          Waiting for widget interaction...
          <button
            type="button"
            className="ml-2 underline"
            onClick={() => engineRef.current?.continueAfterWait()}
          >
            Continue lesson
          </button>
        </div>
      )}
      {/* If a non-pdf_page scene has no actions yet, give the user a way to
          move on so the lesson never feels stuck. */}
      {scene.type !== "pdf_page" && sceneActions.length === 0 && (
        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
          This activity is still being prepared.{" "}
          {hasNext && (
            <button
              type="button"
              className="underline"
              onClick={onNext}
            >
              Skip to next scene
            </button>
          )}
        </div>
      )}

    </section>
  );
}

function ScenePlaceholder({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="flex h-[40vh] flex-col items-center justify-center gap-2 rounded-md border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
      <p className="text-sm font-semibold text-slate-700">
        {title}
      </p>
      <p className="max-w-md text-xs text-slate-500">
        {description}
      </p>
    </div>
  );
}

function buildInitialVisualizationState(
  actions: SceneActionRecord[],
): VisualizationState {
  const configAction = actions.find(
    (action) => action.actionType === "visualization_set",
  );
  const config = configAction
    ? readVisualizationConfig(configAction.action.config)
    : null;
  return {
    config,
    visibleElementIds: config?.elements.map((element) => element.id) ?? [],
    focusedElementIds: [],
    activeStepId: null,
  };
}

// ------ Camera lean-in math ------
interface CameraTransform {
  scale: number;
  tx: number;
  ty: number;
}

const IDENTITY_CAMERA: CameraTransform = { scale: 1, tx: 0, ty: 0 };

// Zoom so the focused item fills a comfortable share of the view, centered on
// it, clamped so the page edges never pull away from the frame. Big targets
// (most of the page) produce no zoom at all — leaning in constantly would be
// dizzying, so small scales snap back to identity.
function computeCameraTransform(
  target: { x: number; y: number; width: number; height: number },
  pageWidth: number,
  pageHeight: number,
  boost: boolean,
): CameraTransform {
  if (pageWidth <= 0 || pageHeight <= 0) return IDENTITY_CAMERA;
  const width = Math.max(0.05, Math.min(1, target.width));
  const height = Math.max(0.03, Math.min(1, target.height));
  // Aim for the item to span ~65% of the view width / ~55% of its height.
  const maxScale = boost ? 1.7 : 1.4;
  const scale = Math.min(0.65 / width, 0.55 / height, maxScale);
  if (scale < 1.12) return IDENTITY_CAMERA;

  const cx = (target.x + target.width / 2) * pageWidth;
  const cy = (target.y + target.height / 2) * pageHeight;
  const clampAxis = (value: number, size: number) =>
    Math.min(0, Math.max(size - scale * size, value));
  return {
    scale,
    tx: clampAxis(pageWidth / 2 - scale * cx, pageWidth),
    ty: clampAxis(pageHeight / 2 - scale * cy, pageHeight),
  };
}

function PdfPageSceneRenderer(props: {
  fileUrl: string | null;
  pageNumber: number;
  renderWidth: number;
  pageWidth: number;
  pageHeight: number;
  targets: PageTarget[];
  overlays: TimedOverlay[];
  currentTime: number;
  debugOverlays: boolean;
  onPdfSize: (w: number, h: number) => void;
  interactive?: boolean;
  onSelectTarget?: (target: PageTarget) => void;
  camera?: CameraTransform;
}) {
  // The fileUrl can be null transiently while Convex re-queries on a chapter
  // switch. Distinguish "still loading" from "truly missing" with a short
  // grace timer so we never flash the "PDF not available" placeholder during
  // a normal transition. We update the grace-expired flag from inside the
  // setTimeout callback (not synchronously in the effect) so React's
  // hooks rules stay happy.
  const [graceExpired, setGraceExpired] = useState(false);
  useEffect(() => {
    if (props.fileUrl) {
      // The URL just appeared — clear the grace flag on the next tick so a
      // future null doesn't immediately count as expired.
      const id = window.setTimeout(() => setGraceExpired(false), 0);
      return () => window.clearTimeout(id);
    }
    const timer = window.setTimeout(() => setGraceExpired(true), 1500);
    return () => window.clearTimeout(timer);
  }, [props.fileUrl]);

  if (!props.fileUrl) {
    if (!graceExpired) {
      return (
        <div className="flex h-[60vh] items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
          Loading page…
        </div>
      );
    }
    return (
      <div className="flex h-[60vh] items-center justify-center text-sm text-slate-500">
        PDF file not available.
      </div>
    );
  }
  const camera = props.camera ?? IDENTITY_CAMERA;
  return (
    <div className="flex w-full justify-center rounded-md bg-slate-50">
      {/* Camera viewport: clips the zoomed page so the lean-in crops at the
          frame instead of spilling into the letterbox. */}
      <div
        className="relative overflow-hidden"
        style={{ width: props.pageWidth, height: props.pageHeight }}
      >
        <div
          className="relative"
          data-pdf-page-frame
          style={{
            width: props.pageWidth,
            height: props.pageHeight,
            transform: `translate(${camera.tx.toFixed(2)}px, ${camera.ty.toFixed(2)}px) scale(${camera.scale.toFixed(4)})`,
            transformOrigin: "0 0",
            transition: "transform 1200ms cubic-bezier(0.33, 1, 0.68, 1)",
            willChange: "transform",
          }}
        >
          <PdfPageCanvas
            fileUrl={props.fileUrl}
            pageNumber={props.pageNumber}
            width={props.renderWidth}
            onSize={props.onPdfSize}
          />
          <TargetAnchorLayer
            targets={props.targets}
            pageWidth={props.pageWidth}
            pageHeight={props.pageHeight}
            debug={props.debugOverlays}
            interactive={props.interactive}
            onSelectTarget={props.onSelectTarget}
          />
          <OverlayLayer
            overlays={props.overlays}
            targets={props.targets}
            pageWidth={props.pageWidth}
            pageHeight={props.pageHeight}
            // We pass a current-time that always falls inside every overlay's
            // own window (overlays come from the ActionEngine and use 0..1e9).
            currentTime={1}
            debug={props.debugOverlays}
          />
        </div>
      </div>
    </div>
  );
}

// Re-exported so the page can use it for resume.
export type { EngineSnapshot } from "./actionEngine";

// Optional convenience: minimal page lesson data fetcher.
export function useScenePlayerQueries(args: {
  documentId: Id<"documents">;
  scene: { _id: string; type: string; pageNumber?: number | null };
  fetchSceneData: boolean;
}) {
  const pageLessonData = useQuery(
    api.lesson.getPageLessonData,
    args.scene.type === "pdf_page" && args.scene.pageNumber
      ? {
          documentId: args.documentId,
          pageNumber: args.scene.pageNumber,
        }
      : "skip",
  );
  const sceneLessonData = useQuery(
    api.lesson.getSceneLessonData,
    args.fetchSceneData && args.scene.type !== "pdf_page"
      ? { sceneId: args.scene._id as Id<"lessonScenes"> }
      : "skip",
  );
  return { pageLessonData, sceneLessonData };
}

// Mutation hook helper for lesson progress.
export function useLessonProgress(documentId: Id<"documents">) {
  const progress = useQuery(api.lesson.getLessonProgress, { documentId });
  const update = useMutation(api.lesson.updateLessonProgress);
  return { progress, update };
}

// Loading placeholder for the player.
export function ScenePlayerLoading() {
  return (
    <div className="flex h-[60vh] items-center justify-center text-sm text-slate-500">
      <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading scene...
    </div>
  );
}
