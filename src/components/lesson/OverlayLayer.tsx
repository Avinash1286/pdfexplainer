"use client";

import type { CSSProperties, RefObject } from "react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PageTarget, TimedOverlay } from "../../../convex/aiSchemas";
import { targetDomId } from "./TargetAnchorLayer";

export interface OverlayLayerProps {
  overlays: TimedOverlay[];
  targets?: PageTarget[];
  pageWidth: number;
  pageHeight: number;
  currentTime: number;
  debug?: boolean;
}

interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface OverlayGeometry {
  primary: PixelRect;
  secondary?: PixelRect;
}

export function OverlayLayer({
  overlays,
  targets = [],
  pageWidth,
  pageHeight,
  currentTime,
  debug,
}: OverlayLayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const measuredTargets = useMeasuredTargets({
    containerRef,
    targets,
    pageWidth,
    pageHeight,
  });

  const targetByKey = useMemo(
    () => new Map(targets.map((target) => [target.targetKey, target])),
    [targets],
  );

  if (pageWidth <= 0 || pageHeight <= 0) return null;

  const inWindow = debug
    ? overlays
    : overlays.filter(
        (overlay) =>
          currentTime >= overlay.start && currentTime <= overlay.end + 0.05,
      );
  // During the lesson, titles and pictures don't get an automatic focus box —
  // a teacher says the title and names a picture without pointing at it. (The
  // tutor's deliberate pointing, id "tutor_*", is exempt, so a learner who
  // clicks a picture to ask about it still sees it spotlighted.) Debug shows all.
  const active = debug
    ? inWindow
    : inWindow.filter((overlay) => !shouldSkipFocusBox(overlay, targetByKey));

  const geometryFor = (overlay: TimedOverlay) =>
    geometryForOverlay({
      overlay,
      measuredTargets,
      targetByKey,
      pageWidth,
      pageHeight,
    });

  // Spotlights/highlights are merged into ONE persistent gliding spotlight
  // (holes keyed by index, not overlay id) so focus *travels* from the
  // previous rect to the next like a teacher's attention, instead of popping.
  // Lasers/pointers get stable index keys for the same reason: position
  // changes transition instead of remounting.
  const spotlightRects = active
    .filter(
      (overlay) =>
        overlay.overlayType === "spotlight" ||
        overlay.overlayType === "highlight",
    )
    .map((overlay) => geometryFor(overlay).primary);
  const lasers = active.filter((overlay) => overlay.overlayType === "laser");
  const pointers = active.filter((overlay) => overlay.overlayType === "pointer");
  const svgExtras = active.filter(
    (overlay) =>
      overlay.overlayType === "circle" ||
      overlay.overlayType === "arrow" ||
      overlay.overlayType === "zoom" ||
      overlay.overlayType === "dim-background",
  );

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-0 z-10"
      style={{ width: pageWidth, height: pageHeight }}
    >
      <svg
        className="absolute inset-0 h-full w-full"
        viewBox={`0 0 ${pageWidth} ${pageHeight}`}
      >
        {spotlightRects.length > 0 && (
          <GlidingSpotlight
            rects={spotlightRects}
            pageWidth={pageWidth}
            pageHeight={pageHeight}
            debug={debug}
          />
        )}
        {svgExtras.map((overlay) => {
          const geometry = geometryFor(overlay);

          switch (overlay.overlayType) {
            case "circle":
              return <CircleOverlay key={overlay.id} rect={geometry.primary} />;
            case "arrow":
              return (
                <ArrowOverlay
                  key={overlay.id}
                  overlayId={overlay.id}
                  fromRect={geometry.secondary}
                  toRect={geometry.primary}
                  pageWidth={pageWidth}
                  pageHeight={pageHeight}
                  defaultStart={{
                    x: overlay.x,
                    y: overlay.y,
                  }}
                  defaultEnd={{
                    x: overlay.x2,
                    y: overlay.y2,
                  }}
                />
              );
            case "zoom":
              return <ZoomOverlay key={overlay.id} rect={geometry.primary} />;
            case "dim-background":
              return (
                <DimBackgroundOverlay
                  key={overlay.id}
                  rect={geometry.primary}
                  pageWidth={pageWidth}
                  pageHeight={pageHeight}
                />
              );
            default:
              return null;
          }
        })}
      </svg>

      {lasers.map((overlay, index) => (
        <LaserOverlay
          key={`laser-${index}`}
          rect={geometryFor(overlay).primary}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
        />
      ))}
      {pointers.map((overlay, index) => (
        <PointerOverlay
          key={`pointer-${index}`}
          rect={geometryFor(overlay).primary}
        />
      ))}
      {/* Callout / quiz-popup cards are intentionally not rendered on the
          PDF — they cluttered the page. The clarification is delivered
          through narration (and the tutor's chat panel) instead. */}
    </div>
  );
}

function useMeasuredTargets(args: {
  containerRef: RefObject<HTMLDivElement | null>;
  targets: PageTarget[];
  pageWidth: number;
  pageHeight: number;
}) {
  const { containerRef, targets, pageWidth, pageHeight } = args;
  const [measuredTargets, setMeasuredTargets] = useState<Map<string, PixelRect>>(
    () => new Map(),
  );

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || targets.length === 0) {
      setMeasuredTargets(new Map());
      return;
    }

    const measure = () => {
      const containerRect = container.getBoundingClientRect();
      // The camera lean-in scales the page wrapper with a CSS transform, so
      // getBoundingClientRect returns *scaled* screen px. Dividing by the
      // container's current scale factor converts back to page-space px,
      // keeping overlay geometry correct at any zoom level.
      const scale = pageWidth > 0 ? containerRect.width / pageWidth : 1;
      if (!Number.isFinite(scale) || scale <= 0) return;
      const scopedAnchors = findTargetAnchors(container);
      const next = new Map<string, PixelRect>();
      for (const target of targets) {
        const element =
          scopedAnchors.get(target.targetKey) ??
          document.getElementById(targetDomId(target.targetKey));
        if (!element) continue;
        const rect = element.getBoundingClientRect();
        next.set(target.targetKey, {
          x: (rect.left - containerRect.left) / scale,
          y: (rect.top - containerRect.top) / scale,
          width: rect.width / scale,
          height: rect.height / scale,
        });
      }
      setMeasuredTargets(next);
    };

    measure();
    const frame = window.requestAnimationFrame(measure);
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    resizeObserver?.observe(container);
    for (const element of findTargetAnchors(container).values()) {
      resizeObserver?.observe(element);
    }
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);

    return () => {
      window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [containerRef, targets, pageWidth, pageHeight]);

  return measuredTargets;
}

function findTargetAnchors(container: HTMLElement): Map<string, HTMLElement> {
  const root = container.parentElement ?? container;
  const anchors = root.querySelectorAll<HTMLElement>("[data-pdf-target-anchor]");
  const byKey = new Map<string, HTMLElement>();
  for (const anchor of anchors) {
    const key = anchor.dataset.targetId;
    if (key) byKey.set(key, anchor);
  }
  return byKey;
}

// How the spotlight's attention travels between focus rects. SVG rect
// geometry (x/y/width/height) is CSS-transitionable in modern browsers, so
// the mask hole and the border ring glide instead of teleporting.
const GLIDE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const GLIDE_TRANSITION = `x 450ms ${GLIDE_EASE}, y 450ms ${GLIDE_EASE}, width 450ms ${GLIDE_EASE}, height 450ms ${GLIDE_EASE}`;

function glideStyle(rect: PixelRect): CSSProperties {
  return {
    x: `${rect.x}px`,
    y: `${rect.y}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    transition: GLIDE_TRANSITION,
  } as CSSProperties;
}

// ONE persistent dim layer for all active spotlights/highlights. Holes are
// keyed by index so when the focus target changes, hole 0 *glides* from the
// old rect to the new one — the eye follows the movement like it follows a
// teacher's hand. Mounting fresh (first focus) draws directly at the target.
function GlidingSpotlight({
  rects,
  pageWidth,
  pageHeight,
  debug,
}: {
  rects: PixelRect[];
  pageWidth: number;
  pageHeight: number;
  debug?: boolean;
}) {
  const maskId = `spotlight-glide-${safeSvgToken(useId())}`;
  const padded = rects.map((rect) => padRect(rect, 5, pageWidth, pageHeight));

  return (
    <g>
      <defs>
        <mask id={maskId}>
          <rect x="0" y="0" width={pageWidth} height={pageHeight} fill="white" />
          {padded.map((rect, index) => (
            <rect
              key={`hole-${index}`}
              rx={6}
              ry={6}
              fill="black"
              style={glideStyle(rect)}
            />
          ))}
        </mask>
      </defs>
      <rect
        x="0"
        y="0"
        width={pageWidth}
        height={pageHeight}
        fill={debug ? "rgba(15, 23, 42, 0.18)" : "rgba(15, 23, 42, 0.58)"}
        mask={`url(#${maskId})`}
      />
      {padded.map((rect, index) => (
        <rect
          key={`ring-${index}`}
          fill="none"
          stroke="rgba(255, 255, 255, 0.92)"
          strokeWidth={2}
          rx={6}
          ry={6}
          style={glideStyle(rect)}
        />
      ))}
    </g>
  );
}

// A hand-drawn circling gesture: a slightly irregular ellipse that overshoots
// past a full turn (like a pen looping around the item) and draws itself on
// via the pathLength/dashoffset trick (.overlay-draw-in in globals.css).
// The jitter is seeded from the rect so re-renders don't reshape the stroke.
function CircleOverlay({ rect }: { rect: PixelRect }) {
  const padded = padRect(rect, 5, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
  return (
    <path
      className="overlay-draw-in"
      d={sketchyEllipsePath(padded)}
      pathLength={1}
      fill="none"
      stroke="rgba(220, 38, 38, 0.88)"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

// Deterministic small PRNG so the sketchy wobble is stable per rect.
function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), t | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function sketchyEllipsePath(rect: PixelRect): string {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const rx = Math.max(8, rect.width / 2);
  const ry = Math.max(8, rect.height / 2);
  const rand = mulberry32(
    Math.round(rect.x * 7 + rect.y * 13 + rect.width * 31 + rect.height * 41),
  );
  // Start upper-right and loop ~1.09 turns so the stroke visibly closes over
  // its own start, the way a quick pen circle does.
  const startAngle = -Math.PI / 3 + rand() * 0.5;
  const totalAngle = Math.PI * 2 * 1.09;
  const steps = 34;
  const points: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = startAngle + (totalAngle * i) / steps;
    const wobble = 1 + (rand() - 0.5) * 0.045;
    const x = cx + Math.cos(angle) * rx * wobble;
    const y = cy + Math.sin(angle) * ry * wobble;
    points.push(`${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  return `M ${points[0]} L ${points.slice(1).join(" L ")}`;
}

function ArrowOverlay({
  overlayId,
  fromRect,
  toRect,
  pageWidth,
  pageHeight,
  defaultStart,
  defaultEnd,
}: {
  overlayId: string;
  fromRect?: PixelRect;
  toRect: PixelRect;
  pageWidth: number;
  pageHeight: number;
  defaultStart: { x?: number; y?: number };
  defaultEnd: { x?: number; y?: number };
}) {
  const end =
    defaultEnd.x != null && defaultEnd.y != null
      ? { x: defaultEnd.x * pageWidth, y: defaultEnd.y * pageHeight }
      : rectCenter(toRect);
  const start =
    fromRect != null
      ? edgePointToward(fromRect, end)
      : defaultStart.x != null && defaultStart.y != null
        ? { x: defaultStart.x * pageWidth, y: defaultStart.y * pageHeight }
        : defaultArrowStart(toRect, pageWidth, pageHeight);
  const markerId = `arrowhead-${safeSvgToken(overlayId)}`;

  return (
    <g>
      <defs>
        <marker
          id={markerId}
          markerWidth="8"
          markerHeight="8"
          refX="6"
          refY="4"
          orient="auto"
          markerUnits="strokeWidth"
        >
          <polygon points="0 0, 8 4, 0 8" fill="rgba(30, 58, 138, 0.92)" />
        </marker>
      </defs>
      <line
        x1={start.x}
        y1={start.y}
        x2={edgePointToward(toRect, start).x}
        y2={edgePointToward(toRect, start).y}
        stroke="rgba(30, 58, 138, 0.92)"
        strokeWidth={2.5}
        strokeLinecap="round"
        markerEnd={`url(#${markerId})`}
      />
    </g>
  );
}

function ZoomOverlay({ rect }: { rect: PixelRect }) {
  const outer = padRect(rect, 7, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
  return (
    <g>
      <rect
        x={outer.x}
        y={outer.y}
        width={outer.width}
        height={outer.height}
        fill="rgba(37, 99, 235, 0.08)"
        stroke="rgba(37, 99, 235, 0.92)"
        strokeWidth={2}
        strokeDasharray="7 4"
        rx={6}
        ry={6}
      />
      <rect
        x={rect.x}
        y={rect.y}
        width={rect.width}
        height={rect.height}
        fill="none"
        stroke="rgba(96, 165, 250, 0.75)"
        strokeWidth={1}
        rx={4}
        ry={4}
      />
    </g>
  );
}

function DimBackgroundOverlay({
  rect,
  pageWidth,
  pageHeight,
}: {
  rect: PixelRect;
  pageWidth: number;
  pageHeight: number;
}) {
  const path =
    `M 0 0 H ${pageWidth} V ${pageHeight} H 0 Z ` +
    `M ${rect.x} ${rect.y} H ${rect.x + rect.width} ` +
    `V ${rect.y + rect.height} H ${rect.x} Z`;
  return <path d={path} fill="rgba(15, 23, 42, 0.55)" fillRule="evenodd" />;
}

function LaserOverlay({
  rect,
  pageWidth,
  pageHeight,
}: {
  rect: PixelRect;
  pageWidth: number;
  pageHeight: number;
}) {
  const center = rectCenter(rect);
  const startLeft = center.x > pageWidth / 2 ? pageWidth + 24 : -24;
  const startTop = center.y > pageHeight / 2 ? pageHeight + 24 : -24;

  return (
    <div
      className="overlay-laser absolute z-20"
      style={
        {
          "--laser-left": `${center.x.toFixed(2)}px`,
          "--laser-top": `${center.y.toFixed(2)}px`,
          "--laser-start-left": `${startLeft}px`,
          "--laser-start-top": `${startTop}px`,
          left: `${center.x.toFixed(2)}px`,
          top: `${center.y.toFixed(2)}px`,
          transform: "translate(-50%, -50%)",
          // Stable index key = no remount between targets, so the dot
          // *travels* to its next position like a real laser pointer.
          transition: `left 420ms ${GLIDE_EASE}, top 420ms ${GLIDE_EASE}`,
        } as CSSProperties
      }
      aria-hidden
    >
      <div className="overlay-laser-ring absolute rounded-full border border-red-500" />
      <div className="h-3 w-3 rounded-full bg-red-500 shadow-[0_0_12px_3px_rgba(239,68,68,0.45)]" />
    </div>
  );
}

function PointerOverlay({ rect }: { rect: PixelRect }) {
  const center = rectCenter(rect);
  return (
    <div
      className="overlay-pointer absolute z-20"
      style={{
        left: `${center.x.toFixed(2)}px`,
        top: `${center.y.toFixed(2)}px`,
        transform: "translate(-50%, -50%)",
        // Travel transition comes from the .overlay-pointer class.
      }}
      aria-hidden
    >
      <div className="overlay-pulse h-8 w-8 rounded-full bg-rose-500/30 ring-2 ring-rose-500" />
    </div>
  );
}


function shouldSkipFocusBox(
  overlay: TimedOverlay,
  targetByKey: Map<string, PageTarget>,
): boolean {
  // The tutor's intentional pointing always shows, even on a title or picture
  // the learner explicitly clicked.
  if (overlay.id.startsWith("tutor_")) return false;
  const key = overlay.targetBlockKeys?.[0];
  if (!key) return false;
  const kind = targetByKey.get(key)?.kind;
  // Titles get said, not pointed at; pictures are decoration/illustration
  // unless they're a real technical figure (kind "diagram"), which is kept.
  return kind === "heading" || kind === "image";
}

function geometryForOverlay(args: {
  overlay: TimedOverlay;
  measuredTargets: Map<string, PixelRect>;
  targetByKey: Map<string, PageTarget>;
  pageWidth: number;
  pageHeight: number;
}): OverlayGeometry {
  const keys = args.overlay.targetBlockKeys ?? [];
  const primaryKey =
    args.overlay.overlayType === "arrow" ? keys.at(-1) : keys[0];
  const secondaryKey =
    args.overlay.overlayType === "arrow" && keys.length > 1 ? keys[0] : undefined;

  return {
    primary: rectForTargetOrOverlay({
      targetKey: primaryKey,
      overlay: args.overlay,
      measuredTargets: args.measuredTargets,
      targetByKey: args.targetByKey,
      pageWidth: args.pageWidth,
      pageHeight: args.pageHeight,
    }),
    secondary: secondaryKey
      ? rectForTargetOrOverlay({
          targetKey: secondaryKey,
          overlay: args.overlay,
          measuredTargets: args.measuredTargets,
          targetByKey: args.targetByKey,
          pageWidth: args.pageWidth,
          pageHeight: args.pageHeight,
        })
      : undefined,
  };
}

function rectForTargetOrOverlay(args: {
  targetKey?: string;
  overlay: TimedOverlay;
  measuredTargets: Map<string, PixelRect>;
  targetByKey: Map<string, PageTarget>;
  pageWidth: number;
  pageHeight: number;
}): PixelRect {
  if (args.targetKey) {
    const measured = args.measuredTargets.get(args.targetKey);
    if (measured) return measured;

    const target = args.targetByKey.get(args.targetKey);
    if (target) {
      return constrainHugeRect(
        {
          x: target.x * args.pageWidth,
          y: target.y * args.pageHeight,
          width: target.width * args.pageWidth,
          height: target.height * args.pageHeight,
        },
        target,
        args.pageWidth,
        args.pageHeight,
      );
    }
  }

  return {
    x: (args.overlay.x ?? 0) * args.pageWidth,
    y: (args.overlay.y ?? 0) * args.pageHeight,
    width: Math.max(1, (args.overlay.width ?? 0.08) * args.pageWidth),
    height: Math.max(1, (args.overlay.height ?? 0.04) * args.pageHeight),
  };
}

function constrainHugeRect(
  rect: PixelRect,
  target: PageTarget,
  pageWidth: number,
  pageHeight: number,
): PixelRect {
  const areaRatio = (rect.width * rect.height) / Math.max(1, pageWidth * pageHeight);
  const diagramLike = target.kind === "diagram" || target.kind === "table";
  const headingLike = target.kind === "heading";
  const tooLarge =
    areaRatio > (diagramLike ? 0.38 : headingLike ? 0.12 : 0.22) ||
    rect.height / Math.max(1, pageHeight) >
      (diagramLike ? 0.42 : headingLike ? 0.11 : 0.24);
  if (!tooLarge) return rect;

  const width = Math.max(
    24,
    Math.min(rect.width, pageWidth * (diagramLike ? 0.74 : headingLike ? 0.55 : 0.62)),
  );
  const height = Math.max(
    16,
    Math.min(rect.height, pageHeight * (diagramLike ? 0.34 : headingLike ? 0.08 : 0.13)),
  );
  return {
    x: clamp(rect.x, 0, Math.max(0, pageWidth - width)),
    y: clamp(rect.y, 0, Math.max(0, pageHeight - height)),
    width,
    height,
  };
}

function rectCenter(rect: PixelRect): { x: number; y: number } {
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
}

function edgePointToward(rect: PixelRect, point: { x: number; y: number }) {
  const center = rectCenter(rect);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return center;

  const scaleX = rect.width > 0 ? Math.abs((rect.width / 2) / dx) : Infinity;
  const scaleY = rect.height > 0 ? Math.abs((rect.height / 2) / dy) : Infinity;
  const scale = Math.min(scaleX, scaleY, 1);
  return {
    x: center.x + dx * scale,
    y: center.y + dy * scale,
  };
}

function defaultArrowStart(
  target: PixelRect,
  pageWidth: number,
  pageHeight: number,
) {
  const center = rectCenter(target);
  return {
    x: center.x < pageWidth / 2 ? Math.max(8, center.x - 90) : Math.min(pageWidth - 8, center.x + 90),
    y: center.y < pageHeight / 2 ? Math.max(8, center.y - 70) : Math.min(pageHeight - 8, center.y + 70),
  };
}

function padRect(
  rect: PixelRect,
  pad: number,
  pageWidth: number,
  pageHeight: number,
): PixelRect {
  const x = Math.max(0, rect.x - pad);
  const y = Math.max(0, rect.y - pad);
  return {
    x,
    y,
    width: Math.max(1, Math.min(pageWidth - x, rect.width + pad * 2)),
    height: Math.max(1, Math.min(pageHeight - y, rect.height + pad * 2)),
  };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

function safeSvgToken(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_");
}
