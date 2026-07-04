"use client";

import type { PageTarget } from "../../../convex/aiSchemas";

export interface TargetAnchorLayerProps {
  targets: PageTarget[];
  pageWidth: number;
  pageHeight: number;
  debug?: boolean;
  /** When true, anchors are clickable "ask about this" hotspots (Feature 3). */
  interactive?: boolean;
  onSelectTarget?: (target: PageTarget) => void;
}

export function TargetAnchorLayer({
  targets,
  pageWidth,
  pageHeight,
  debug,
  interactive,
  onSelectTarget,
}: TargetAnchorLayerProps) {
  if (pageWidth <= 0 || pageHeight <= 0 || targets.length === 0) return null;

  return (
    <div
      // The container never captures pointer events; individual anchors opt in
      // when interactive so gaps between them still pass clicks to the viewer.
      className="pointer-events-none absolute inset-0 z-[2]"
      style={{ width: pageWidth, height: pageHeight }}
      data-pdf-target-layer
      aria-hidden={!interactive}
    >
      {targets.map((target) => {
        const rect = targetRect(target, pageWidth, pageHeight);
        return (
          <div
            key={target.targetKey}
            id={targetDomId(target.targetKey)}
            data-target-id={target.targetKey}
            data-pdf-target={target.targetKey}
            data-pdf-target-anchor
            title={interactive || debug ? target.label : undefined}
            role={interactive ? "button" : undefined}
            onClick={
              interactive && onSelectTarget
                ? (event) => {
                    event.stopPropagation();
                    onSelectTarget(target);
                  }
                : undefined
            }
            className={[
              "absolute",
              interactive
                ? "pointer-events-auto cursor-pointer rounded-sm bg-teal-300/5 ring-1 ring-teal-400/50 transition-colors hover:bg-teal-300/25 hover:ring-2 hover:ring-teal-500"
                : debug
                  ? "rounded border border-cyan-500/70 bg-cyan-300/10"
                  : "opacity-0",
            ].join(" ")}
            style={{
              left: `${rect.x}px`,
              top: `${rect.y}px`,
              width: `${rect.width}px`,
              height: `${rect.height}px`,
            }}
          />
        );
      })}
    </div>
  );
}

export function targetDomId(targetKey: string): string {
  return `pdf-target-${safeDomToken(targetKey)}`;
}

function safeDomToken(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_");
}

function targetRect(target: PageTarget, pageWidth: number, pageHeight: number) {
  const x = clamp(target.x, 0, 1) * pageWidth;
  const y = clamp(target.y, 0, 1) * pageHeight;
  const maxWidth = Math.max(1, pageWidth - x);
  const maxHeight = Math.max(1, pageHeight - y);
  const rect = {
    x,
    y,
    width: Math.max(1, Math.min(maxWidth, target.width * pageWidth)),
    height: Math.max(1, Math.min(maxHeight, target.height * pageHeight)),
  };
  return constrainHugeTargetRect(rect, target, pageWidth, pageHeight);
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

function constrainHugeTargetRect(
  rect: { x: number; y: number; width: number; height: number },
  target: PageTarget,
  pageWidth: number,
  pageHeight: number,
) {
  const pageArea = Math.max(1, pageWidth * pageHeight);
  const area = rect.width * rect.height;
  const diagramLike = target.kind === "diagram" || target.kind === "table";
  const headingLike = target.kind === "heading";
  const tooLarge =
    area / pageArea > (diagramLike ? 0.38 : headingLike ? 0.12 : 0.22) ||
    rect.height / pageHeight > (diagramLike ? 0.42 : headingLike ? 0.11 : 0.24);
  if (!tooLarge) return rect;

  const maxWidth = pageWidth * (diagramLike ? 0.74 : headingLike ? 0.55 : 0.62);
  const maxHeight = pageHeight * (diagramLike ? 0.34 : headingLike ? 0.08 : 0.13);
  const width = Math.max(24, Math.min(rect.width, maxWidth));
  const height = Math.max(16, Math.min(rect.height, maxHeight));
  return {
    x: clamp(rect.x, 0, Math.max(0, pageWidth - width)),
    y: clamp(rect.y, 0, Math.max(0, pageHeight - height)),
    width,
    height,
  };
}
