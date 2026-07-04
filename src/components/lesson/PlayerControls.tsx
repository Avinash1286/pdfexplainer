"use client";

import {
  RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Settings as SettingsIcon,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { cn } from "@/lib/utils";

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export interface PlayerChapter {
  /** Stable id (used to match the active chapter). */
  id: string;
  /** Human-readable title shown in the hover tooltip. */
  title: string;
  /** Optional page number, surfaced in the tooltip. */
  pageNumber?: number | null;
  /**
   * Duration in seconds. May be null while the page is still being prepared;
   * such segments fall back to a placeholder slot in the timeline.
   */
  durationSec: number | null;
  /** When false the segment renders disabled (e.g. still preparing). */
  ready?: boolean;
}

export interface PlayerControlsProps {
  /** Kept for API compat — the audio element lives in the parent. */
  audioRef: RefObject<HTMLAudioElement | null>;
  audioUrl: string | null;
  /** Duration of the *current chapter* (used for current-chapter seeking). */
  duration: number;
  /** Current playback time within the current chapter. */
  currentTime: number;
  isPlaying: boolean;
  playbackRate: number;
  sequenceComplete: boolean;
  canPlay?: boolean;
  hasPrev?: boolean;
  hasNext?: boolean;
  /** When false, the bar fades out (YouTube-style auto-hide). */
  visible?: boolean;
  isFullscreen?: boolean;
  /** Render the "show target boxes" toggle inside the settings popover. */
  debug?: boolean;
  /** Volume 0..1, applied to the audio element. */
  volume: number;
  muted: boolean;
  /** Combined chaptered timeline. */
  chapters: PlayerChapter[];
  currentChapterId: string;
  /** Title shown next to the play button (chapter title). */
  chapterDisplayTitle?: string;
  /** When true, hide the "narration prep" hint — used for quiz scenes that
   *  intentionally have no audio. */
  suppressNoAudioHint?: boolean;
  onPlayPause: () => void;
  /** Seek within the current chapter (seconds). */
  onSeek: (seconds: number) => void;
  onSelectChapter: (chapterId: string, seekSec?: number) => void;
  onRateChange: (r: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onReplay: () => void;
  onFullscreenToggle?: () => void;
  onDebugChange?: (debug: boolean) => void;
  onVolumeChange: (volume: number) => void;
  onMuteToggle: () => void;
}

export function PlayerControls(props: PlayerControlsProps) {
  const {
    audioUrl,
    duration,
    currentTime,
    isPlaying,
    playbackRate,
    sequenceComplete,
    canPlay,
    hasPrev,
    hasNext,
    visible = true,
    isFullscreen = false,
    debug = false,
    volume,
    muted,
    chapters,
    currentChapterId,
    chapterDisplayTitle,
    suppressNoAudioHint = false,
    onPlayPause,
    onSeek,
    onSelectChapter,
    onRateChange,
    onPrev,
    onNext,
    onReplay,
    onFullscreenToggle,
    onDebugChange,
    onVolumeChange,
    onMuteToggle,
  } = props;

  const hasPlayable = canPlay ?? !!audioUrl;

  // Combined elapsed time / total time derived from chapter durations.
  const { totalDuration, elapsedToCurrent } = useMemo(() => {
    let total = 0;
    let before = 0;
    let foundCurrent = false;
    for (const ch of chapters) {
      const d = ch.durationSec ?? 0;
      if (!foundCurrent) {
        if (ch.id === currentChapterId) {
          foundCurrent = true;
        } else {
          before += d;
        }
      }
      total += d;
    }
    return { totalDuration: total, elapsedToCurrent: before };
  }, [chapters, currentChapterId]);

  const combinedCurrent = elapsedToCurrent + Math.max(0, currentTime || 0);
  const combinedTotal =
    totalDuration > 0
      ? totalDuration
      : duration > 0
        ? duration
        : 0;

  return (
    <div
      aria-hidden={!visible}
      className={cn(
        "absolute inset-x-0 bottom-0 z-30",
        "bg-gradient-to-t from-black/90 via-black/55 to-transparent",
        "rounded-b-lg px-2 pt-12 pb-1.5 text-white",
        // Match the top title overlay's fade. We only force the bar to stay
        // visible when a descendant has *keyboard* focus (focus-visible), not
        // for sticky mouse-click focus — otherwise clicking play would pin
        // the bar permanently because the play button retains focus.
        "transition-opacity duration-200 has-[:focus-visible]:opacity-100",
        visible ? "opacity-100" : "pointer-events-none opacity-0",
      )}
    >
      {!hasPlayable && !suppressNoAudioHint && (
        <p className="mx-auto mb-1 max-w-md text-center text-[11px] text-white/85">
          Narration is still being prepared for this scene.
        </p>
      )}

      <ChapteredProgressBar
        chapters={chapters}
        currentChapterId={currentChapterId}
        currentTime={currentTime}
        currentChapterDuration={duration}
        onSeekWithinCurrent={onSeek}
        onSelectChapter={onSelectChapter}
        hasPlayable={hasPlayable}
      />

      <div className="flex items-center gap-0.5 px-1">
        <YtIconButton
          onClick={onPrev}
          disabled={hasPrev === false}
          aria-label="Previous chapter"
          title="Previous chapter (Shift + ←)"
        >
          <ChevronLeft className="h-5 w-5" />
        </YtIconButton>
        <YtIconButton
          onClick={onPlayPause}
          disabled={!hasPlayable}
          aria-label={isPlaying ? "Pause" : "Play"}
          title={isPlaying ? "Pause (k)" : "Play (k)"}
        >
          {isPlaying ? (
            <Pause className="h-5 w-5 fill-white" />
          ) : (
            <Play className="h-5 w-5 fill-white" />
          )}
        </YtIconButton>
        <YtIconButton
          onClick={onNext}
          disabled={hasNext === false}
          aria-label="Next chapter"
          title="Next chapter (Shift + →)"
        >
          <ChevronRight className="h-5 w-5" />
        </YtIconButton>
        <YtIconButton
          onClick={onReplay}
          disabled={!hasPlayable}
          aria-label="Replay scene"
          title="Replay scene (r)"
        >
          <RotateCcw className="h-4 w-4" />
        </YtIconButton>

        <VolumeControl
          volume={volume}
          muted={muted}
          onVolumeChange={onVolumeChange}
          onMuteToggle={onMuteToggle}
        />

        <span className="ml-1.5 select-none font-mono text-[12px] tabular-nums text-white/95">
          {formatTime(combinedCurrent)}{" "}
          <span className="text-white/55">/ {formatTime(combinedTotal)}</span>
        </span>

        {chapterDisplayTitle && (
          <span
            className="ml-2 hidden min-w-0 max-w-[28ch] truncate text-[12px] font-medium text-white/95 md:inline"
            title={chapterDisplayTitle}
          >
            {chapterDisplayTitle}
          </span>
        )}

        <div className="ml-auto flex items-center gap-0.5">
          {sequenceComplete && (
            <span className="hidden h-7 items-center gap-1 rounded-full bg-emerald-500/15 px-2 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-400/30 sm:inline-flex">
              <CheckCircle2 className="h-3 w-3" /> Complete
            </span>
          )}

          <SettingsMenu
            playbackRate={playbackRate}
            onRateChange={onRateChange}
            debug={debug}
            onDebugChange={onDebugChange}
          />

          {onFullscreenToggle && (
            <YtIconButton
              onClick={onFullscreenToggle}
              aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              title={isFullscreen ? "Exit fullscreen (f)" : "Fullscreen (f)"}
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </YtIconButton>
          )}
        </div>
      </div>
    </div>
  );
}

function YtIconButton({
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/95 transition-colors",
        "hover:bg-white/20 hover:text-white",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60",
        "disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-white/95",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

function VolumeControl({
  volume,
  muted,
  onVolumeChange,
  onMuteToggle,
}: {
  volume: number;
  muted: boolean;
  onVolumeChange: (v: number) => void;
  onMuteToggle: () => void;
}) {
  const [hovering, setHovering] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const effectiveVolume = muted ? 0 : Math.max(0, Math.min(1, volume));

  const VolumeIcon =
    muted || effectiveVolume === 0
      ? VolumeX
      : effectiveVolume < 0.5
        ? Volume1
        : Volume2;

  // Slider expands on hover/focus, just like YouTube.
  return (
    <div
      ref={containerRef}
      className="relative flex items-center"
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      onFocus={() => setHovering(true)}
      onBlur={(e) => {
        if (!containerRef.current?.contains(e.relatedTarget as Node)) {
          setHovering(false);
        }
      }}
    >
      <YtIconButton
        onClick={onMuteToggle}
        aria-label={muted ? "Unmute" : "Mute"}
        title={muted ? "Unmute (m)" : "Mute (m)"}
      >
        <VolumeIcon className="h-5 w-5" />
      </YtIconButton>
      <div
        className={cn(
          "overflow-hidden transition-[width] duration-200",
          hovering ? "w-20 pr-2" : "w-0",
        )}
      >
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={effectiveVolume}
          onChange={(e) => onVolumeChange(Number(e.target.value))}
          aria-label="Volume"
          className="vol-slider h-1 w-full cursor-pointer appearance-none rounded-full bg-white/30 accent-white"
          style={{
            backgroundImage: `linear-gradient(to right, white 0%, white ${
              effectiveVolume * 100
            }%, rgba(255,255,255,0.3) ${effectiveVolume * 100}%, rgba(255,255,255,0.3) 100%)`,
          }}
        />
      </div>
    </div>
  );
}

function ChapteredProgressBar({
  chapters,
  currentChapterId,
  currentTime,
  currentChapterDuration,
  onSeekWithinCurrent,
  onSelectChapter,
  hasPlayable,
}: {
  chapters: PlayerChapter[];
  currentChapterId: string;
  currentTime: number;
  currentChapterDuration: number;
  onSeekWithinCurrent: (seconds: number) => void;
  onSelectChapter: (id: string, seekSec?: number) => void;
  hasPlayable: boolean;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    pct: number;
    chapter: PlayerChapter;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Sized weights: each chapter is sized by its duration if known, otherwise
  // gets a small placeholder size so the segment is still visible.
  const PLACEHOLDER_WEIGHT = 30; // seconds
  const weights = chapters.map((c) => c.durationSec ?? PLACEHOLDER_WEIGHT);
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  const widths = weights.map((w) => (w / totalWeight) * 100);

  const currentChapterIndex = chapters.findIndex(
    (c) => c.id === currentChapterId,
  );
  const safeCurrentDuration =
    Number.isFinite(currentChapterDuration) && currentChapterDuration > 0
      ? currentChapterDuration
      : (chapters[currentChapterIndex]?.durationSec ?? 0);

  const interactive = hasPlayable && chapters.length > 0;

  const pctFromClientX = (clientX: number): number | null => {
    const el = trackRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  // Locate the chapter that occupies a given track percentage.
  const chapterAtPct = useCallback(
    (pct: number): { index: number; localPct: number } | null => {
      if (chapters.length === 0) return null;
      let acc = 0;
      for (let i = 0; i < chapters.length; i++) {
        const next = acc + widths[i];
        if (pct * 100 <= next || i === chapters.length - 1) {
          const localPct =
            widths[i] > 0 ? Math.max(0, (pct * 100 - acc) / widths[i]) : 0;
          return { index: i, localPct: Math.min(1, localPct) };
        }
        acc = next;
      }
      return null;
    },
    [chapters, widths],
  );

  const handleSeekToTrackPct = useCallback(
    (pct: number) => {
      const hit = chapterAtPct(pct);
      if (!hit) return;
      const target = chapters[hit.index];
      if (target.id === currentChapterId) {
        const dur = safeCurrentDuration;
        if (dur > 0) onSeekWithinCurrent(hit.localPct * dur);
      } else {
        // Switch to the clicked chapter and ask the host to land the playhead
        // at the user-clicked position within it (YouTube-style).
        const targetDuration = target.durationSec ?? 0;
        const seekSec =
          targetDuration > 0 ? hit.localPct * targetDuration : undefined;
        onSelectChapter(target.id, seekSec);
      }
    },
    [
      chapterAtPct,
      chapters,
      currentChapterId,
      onSeekWithinCurrent,
      onSelectChapter,
      safeCurrentDuration,
    ],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactive) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    const pct = pctFromClientX(e.clientX);
    if (pct === null) return;
    const hit = chapterAtPct(pct);
    if (hit) setHoverInfo({ pct, chapter: chapters[hit.index] });
    handleSeekToTrackPct(pct);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactive) return;
    const pct = pctFromClientX(e.clientX);
    if (pct === null) return;
    const hit = chapterAtPct(pct);
    if (hit) setHoverInfo({ pct, chapter: chapters[hit.index] });
    if (isDragging) handleSeekToTrackPct(pct);
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* no-op */
    }
    setIsDragging(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!interactive) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      const next = Math.max(0, currentTime - 5);
      onSeekWithinCurrent(next);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = Math.min(safeCurrentDuration, currentTime + 5);
      onSeekWithinCurrent(next);
    } else if (e.key === "Home") {
      e.preventDefault();
      onSeekWithinCurrent(0);
    } else if (e.key === "End") {
      e.preventDefault();
      onSeekWithinCurrent(safeCurrentDuration);
    }
  };

  // Cumulative left offset (in %) for each chapter.
  const offsets: number[] = [];
  let acc = 0;
  for (const w of widths) {
    offsets.push(acc);
    acc += w;
  }

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={interactive ? 0 : -1}
      aria-label="Lesson timeline"
      aria-valuemin={0}
      aria-valuemax={Math.round(safeCurrentDuration)}
      aria-valuenow={Math.round(currentTime)}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerLeave={() => {
        if (!isDragging) setHoverInfo(null);
      }}
      className={cn(
        "group relative mb-1 h-3 touch-none select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40",
        interactive ? "cursor-pointer" : "cursor-default opacity-60",
      )}
    >
      <div
        className={cn(
          "absolute inset-x-0 top-1/2 -translate-y-1/2 flex gap-[2px] transition-[height] duration-150",
          isDragging ? "h-[5px]" : "h-[3px] group-hover:h-[5px]",
        )}
      >
        {chapters.map((chapter, idx) => {
          const w = widths[idx];
          const isCurrent = chapter.id === currentChapterId;
          const isPast = currentChapterIndex >= 0 && idx < currentChapterIndex;
          const isHovered = hoverInfo?.chapter.id === chapter.id;
          let fillPct = 0;
          if (isPast) fillPct = 100;
          else if (isCurrent) {
            fillPct =
              safeCurrentDuration > 0
                ? Math.max(
                    0,
                    Math.min(100, (currentTime / safeCurrentDuration) * 100),
                  )
                : 0;
          }
          const buffered =
            isHovered && hoverInfo
              ? Math.max(
                  0,
                  Math.min(
                    100,
                    ((hoverInfo.pct * 100 - offsets[idx]) / Math.max(0.01, w)) *
                      100,
                  ),
                )
              : 0;
          return (
            <div
              key={chapter.id}
              className={cn(
                "relative h-full overflow-hidden first:rounded-l-full last:rounded-r-full",
                "bg-white/30",
                chapter.ready === false && "bg-white/15",
                isHovered && "bg-white/40",
              )}
              style={{ width: `${w}%` }}
            >
              {buffered > 0 && (
                <div
                  className="absolute inset-y-0 left-0 bg-white/45"
                  style={{ width: `${buffered}%` }}
                />
              )}
              <div
                className="absolute inset-y-0 left-0 bg-red-600"
                style={{ width: `${fillPct}%` }}
              />
            </div>
          );
        })}
      </div>

      {/* Scrubber knob lives on the combined track (red dot). */}
      <Scrubber
        offsets={offsets}
        widths={widths}
        currentChapterIndex={currentChapterIndex}
        currentTime={currentTime}
        currentChapterDuration={safeCurrentDuration}
        visible={isDragging}
      />

      {hoverInfo && (
        <ChapterTooltip
          chapter={hoverInfo.chapter}
          pct={hoverInfo.pct}
        />
      )}
    </div>
  );
}

function Scrubber({
  offsets,
  widths,
  currentChapterIndex,
  currentTime,
  currentChapterDuration,
  visible,
}: {
  offsets: number[];
  widths: number[];
  currentChapterIndex: number;
  currentTime: number;
  currentChapterDuration: number;
  visible: boolean;
}) {
  if (currentChapterIndex < 0) return null;
  const offset = offsets[currentChapterIndex] ?? 0;
  const width = widths[currentChapterIndex] ?? 0;
  const localPct =
    currentChapterDuration > 0
      ? Math.max(0, Math.min(1, currentTime / currentChapterDuration))
      : 0;
  const left = offset + localPct * width;
  return (
    <div
      className={cn(
        "pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-600 shadow transition-opacity",
        visible ? "opacity-100" : "opacity-0 group-hover:opacity-100",
      )}
      style={{ left: `${left}%` }}
    />
  );
}

function ChapterTooltip({
  chapter,
  pct,
}: {
  chapter: PlayerChapter;
  pct: number;
}) {
  // Clamp the tooltip horizontally so it never spills past the bar edges.
  const left = `clamp(0%, ${pct * 100}%, 100%)`;
  return (
    <div
      className="pointer-events-none absolute bottom-full mb-2 -translate-x-1/2 whitespace-nowrap rounded-md bg-black/85 px-2.5 py-1 text-[11px] font-medium text-white shadow-lg ring-1 ring-white/10"
      style={{ left }}
    >
      <span className="opacity-70">
        {chapter.pageNumber ? `Page ${chapter.pageNumber} · ` : ""}
      </span>
      {chapter.title}
      {chapter.ready === false && (
        <span className="ml-1 text-amber-300">· preparing</span>
      )}
    </div>
  );
}

function SettingsMenu({
  playbackRate,
  onRateChange,
  debug,
  onDebugChange,
}: {
  playbackRate: number;
  onRateChange: (r: number) => void;
  debug: boolean;
  onDebugChange?: (debug: boolean) => void;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="relative">
      <YtIconButton
        onClick={() => setOpen((v) => !v)}
        aria-label="Settings"
        title="Settings"
        aria-expanded={open}
      >
        <SettingsIcon
          className={cn("h-4 w-4 transition-transform", open && "rotate-45")}
        />
      </YtIconButton>
      {open && (
        <>
          <button
            type="button"
            aria-hidden
            tabIndex={-1}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-40 cursor-default"
          />
          <div
            role="menu"
            className="absolute bottom-full right-0 z-50 mb-2 w-60 overflow-hidden rounded-lg border border-white/10 bg-slate-900/95 text-slate-100 shadow-2xl ring-1 ring-black/20 backdrop-blur"
          >
            <div className="px-3 py-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Speed
              </p>
              <div className="mt-1.5 grid grid-cols-4 gap-1">
                {RATES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => onRateChange(r)}
                    className={cn(
                      "h-7 rounded text-[11px] font-medium transition-colors",
                      playbackRate === r
                        ? "bg-white text-slate-950"
                        : "bg-white/5 text-slate-200 hover:bg-white/10",
                    )}
                  >
                    {r === 1 ? "Normal" : `${r}x`}
                  </button>
                ))}
              </div>
            </div>
            {onDebugChange && (
              <div className="border-t border-white/10 px-3 py-2.5">
                <label className="flex cursor-pointer items-center justify-between gap-3 text-xs text-slate-200">
                  <span className="font-medium">Show target boxes</span>
                  <input
                    type="checkbox"
                    checked={debug}
                    onChange={(e) => onDebugChange(e.target.checked)}
                    className="h-4 w-4 accent-red-500"
                  />
                </label>
                <p className="mt-1 text-[10px] text-slate-400">
                  Highlights AI-detected regions on the page.
                </p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function formatTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) return "0:00";
  const total = Math.floor(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${sec
      .toString()
      .padStart(2, "0")}`;
  }
  return `${m}:${sec.toString().padStart(2, "0")}`;
}
