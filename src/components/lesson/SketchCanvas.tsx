"use client";

import { useEffect, useMemo, useRef } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { ChevronLeft, ChevronRight, PenLine, X } from "lucide-react";
import type {
  DiagramElement,
  PlayableDerivationStep,
  PlayableDiagramStep,
  PlayableSketch,
} from "../../../convex/aiSchemas";
import {
  SKETCH_CANVAS_HEIGHT,
  SKETCH_CANVAS_WIDTH,
} from "../../../convex/aiSchemas";
import { cn } from "@/lib/utils";

export interface SketchCanvasProps {
  sketch: PlayableSketch;
  activeIndex: number;
  onAdvance: () => void;
  onGoTo: (index: number) => void;
  onClose: () => void;
  volume: number;
  muted: boolean;
}

// A board overlay that "writes/draws" a worked explanation step by step:
// either a derivation (stacked KaTeX lines) or a diagram (nodes + arrows),
// each step revealed as its spoken clip plays — like a teacher at the board.
export function SketchCanvas({
  sketch,
  activeIndex,
  onAdvance,
  onGoTo,
  onClose,
  volume,
  muted,
}: SketchCanvasProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const steps = sketch.board.steps;

  // Play the active step's clip and advance when it ends; read-time fallback.
  useEffect(() => {
    const step = steps[activeIndex];
    if (!step) return;
    let cancelled = false;
    let readTimer: number | null = null;

    const startReadTimer = () => {
      const words = step.say.trim().split(/\s+/).filter(Boolean).length;
      const ms = Math.max(2800, (words / 2.6) * 1000 + 900);
      readTimer = window.setTimeout(() => {
        if (!cancelled) onAdvance();
      }, ms);
    };

    const audio = audioRef.current;
    if (step.audioUrl && audio) {
      const onEnded = () => {
        if (!cancelled) onAdvance();
      };
      audio.src = step.audioUrl;
      audio.currentTime = 0;
      audio.addEventListener("ended", onEnded);
      void audio.play().catch(() => {
        if (!cancelled) startReadTimer();
      });
      return () => {
        cancelled = true;
        audio.removeEventListener("ended", onEnded);
        audio.pause();
        if (readTimer !== null) window.clearTimeout(readTimer);
      };
    }

    startReadTimer();
    return () => {
      cancelled = true;
      if (readTimer !== null) window.clearTimeout(readTimer);
    };
  }, [steps, activeIndex, onAdvance]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = Math.max(0, Math.min(1, volume));
    audio.muted = muted;
  }, [volume, muted]);

  const activeStep = steps[activeIndex];

  return (
    <div
      onClick={(event) => event.stopPropagation()}
      className="pointer-events-auto flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-slate-950 text-white">
            <PenLine className="h-4 w-4" />
          </span>
          <p className="truncate text-sm font-semibold text-slate-900">
            {sketch.title}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="mr-1 tabular-nums text-xs text-slate-500">
            {activeIndex + 1}/{steps.length}
          </span>
          <button
            type="button"
            aria-label="Previous step"
            disabled={activeIndex === 0}
            onClick={() => onGoTo(activeIndex - 1)}
            className="grid h-7 w-7 place-items-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="Next step"
            disabled={activeIndex >= steps.length - 1}
            onClick={() => onAdvance()}
            className="grid h-7 w-7 place-items-center rounded-full text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="grid h-7 w-7 place-items-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
        {sketch.board.kind === "derivation" ? (
          <DerivationView steps={sketch.board.steps} activeIndex={activeIndex} />
        ) : (
          <DiagramView
            elements={sketch.board.elements}
            steps={sketch.board.steps}
            activeIndex={activeIndex}
          />
        )}
      </div>

      {activeStep?.say && (
        <div className="border-t border-slate-200 bg-slate-50 px-5 py-3">
          <p className="text-sm leading-relaxed text-slate-700">
            {activeStep.say}
          </p>
        </div>
      )}

      <audio ref={audioRef} preload="auto" hidden />
    </div>
  );
}

function DerivationView({
  steps,
  activeIndex,
}: {
  steps: PlayableDerivationStep[];
  activeIndex: number;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [activeIndex]);

  return (
    <div ref={scrollRef} className="space-y-4">
      {steps.slice(0, activeIndex + 1).map((step, index) => (
        <div
          key={index}
          className={cn(
            "sketch-step-in transition-opacity duration-300",
            index === activeIndex ? "opacity-100" : "opacity-55",
          )}
        >
          {step.text && (
            <p className="mb-1 text-sm font-medium text-slate-700">
              {step.text}
            </p>
          )}
          {step.latex && (
            <div
              className="overflow-x-auto py-1 text-slate-900"
              dangerouslySetInnerHTML={{ __html: katexHtml(step.latex, true) }}
            />
          )}
        </div>
      ))}
    </div>
  );
}

function DiagramView({
  elements,
  steps,
  activeIndex,
}: {
  elements: DiagramElement[];
  steps: PlayableDiagramStep[];
  activeIndex: number;
}) {
  const revealedIds = useMemo(() => {
    const ids = new Set<string>();
    for (let i = 0; i <= activeIndex && i < steps.length; i += 1) {
      for (const id of steps[i].revealIds) ids.add(id);
    }
    return ids;
  }, [steps, activeIndex]);

  const revealed = elements.filter((el) => revealedIds.has(el.id));
  // Draw connectors first, then boxes/labels on top. Latex is overlaid as HTML.
  const order: Record<DiagramElement["kind"], number> = {
    line: 0,
    arrow: 1,
    node: 2,
    text: 3,
    latex: 4,
  };
  const svgElements = [...revealed]
    .filter((el) => el.kind !== "latex")
    .sort((a, b) => order[a.kind] - order[b.kind]);
  const latexElements = revealed.filter(
    (el): el is Extract<DiagramElement, { kind: "latex" }> =>
      el.kind === "latex",
  );

  return (
    <div className="relative mx-auto w-full max-w-2xl">
      <svg
        className="block h-auto w-full"
        viewBox={`0 0 ${SKETCH_CANVAS_WIDTH} ${SKETCH_CANVAS_HEIGHT}`}
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <marker
            id="sketch-arrowhead"
            markerWidth="10"
            markerHeight="10"
            refX="8"
            refY="4"
            orient="auto"
            markerUnits="strokeWidth"
          >
            <polygon points="0 0, 9 4, 0 8" fill="#0f172a" />
          </marker>
        </defs>
        {svgElements.map((el) => (
          <DiagramElementView key={el.id} element={el} />
        ))}
      </svg>
      {latexElements.map((el) => (
        <div
          key={el.id}
          className="sketch-fade-in pointer-events-none absolute -translate-y-1/2 text-slate-900"
          style={{
            left: `${(el.x / SKETCH_CANVAS_WIDTH) * 100}%`,
            top: `${(el.y / SKETCH_CANVAS_HEIGHT) * 100}%`,
          }}
          dangerouslySetInnerHTML={{ __html: katexHtml(el.tex, false) }}
        />
      ))}
    </div>
  );
}

function DiagramElementView({ element }: { element: DiagramElement }) {
  if (element.kind === "line") {
    return (
      <line
        x1={element.x1}
        y1={element.y1}
        x2={element.x2}
        y2={element.y2}
        stroke="#94a3b8"
        strokeWidth={2}
        strokeLinecap="round"
        pathLength={1}
        className="sketch-draw-in"
      />
    );
  }

  if (element.kind === "arrow") {
    const mx = (element.x1 + element.x2) / 2;
    const my = (element.y1 + element.y2) / 2;
    return (
      <g>
        <line
          x1={element.x1}
          y1={element.y1}
          x2={element.x2}
          y2={element.y2}
          stroke="#0f172a"
          strokeWidth={2.5}
          strokeLinecap="round"
          markerEnd="url(#sketch-arrowhead)"
          pathLength={1}
          className="sketch-draw-in"
        />
        {element.label && (
          <text
            x={mx}
            y={my - 8}
            textAnchor="middle"
            fontSize={19}
            className="sketch-fade-in fill-slate-600"
          >
            {element.label}
          </text>
        )}
      </g>
    );
  }

  if (element.kind === "text") {
    return (
      <text
        x={element.x}
        y={element.y}
        fontSize={element.emphasis ? 26 : 22}
        style={element.emphasis ? { fontWeight: 700 } : undefined}
        className={cn(
          "sketch-fade-in",
          element.emphasis ? "fill-slate-900" : "fill-slate-700",
        )}
      >
        {element.content}
      </text>
    );
  }

  // latex is drawn as an HTML overlay (see DiagramView), not inside the SVG.
  if (element.kind === "latex") return null;

  // node
  const width = element.width ?? 200;
  const height = element.height ?? 90;
  const cx = element.x + width / 2;
  const cy = element.y + height / 2;
  const lines = wrapLabel(element.label, Math.max(8, Math.floor(width / 11)));
  const lineHeight = 26;
  const startY = cy - ((lines.length - 1) * lineHeight) / 2 + 7;

  return (
    <g className="sketch-fade-in">
      {element.shape === "ellipse" ? (
        <ellipse
          cx={cx}
          cy={cy}
          rx={width / 2}
          ry={height / 2}
          fill="#ffffff"
          stroke="#1e293b"
          strokeWidth={2.5}
        />
      ) : (
        <rect
          x={element.x}
          y={element.y}
          width={width}
          height={height}
          rx={12}
          fill="#ffffff"
          stroke="#1e293b"
          strokeWidth={2.5}
        />
      )}
      <text
        x={cx}
        textAnchor="middle"
        fontSize={22}
        style={{ fontWeight: 600 }}
        className="fill-slate-900"
      >
        {lines.map((line, index) => (
          <tspan key={index} x={cx} y={startY + index * lineHeight}>
            {line}
          </tspan>
        ))}
      </text>
    </g>
  );
}

function katexHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, { throwOnError: false, displayMode });
  } catch {
    return tex;
  }
}

function wrapLabel(label: string, maxChars: number): string[] {
  const words = label.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (!line) {
      line = word;
    } else if ((line + " " + word).length <= maxChars) {
      line += " " + word;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [label];
}
