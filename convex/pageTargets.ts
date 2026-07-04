import type { ImportantRegion, PageAnalysis, PageTarget } from "./aiSchemas";

export interface PageTargetBuildResult {
  targets: PageTarget[];
  regionTargetKeys: Map<string, string[]>;
}

export function mergePageTargets(args: {
  pageNumber: number;
  textTargets: PageTarget[];
  regions: ImportantRegion[];
}): PageTargetBuildResult {
  const targets = args.textTargets.map((target, index) => ({
    ...target,
    order: index,
  }));
  const regionTargetKeys = new Map<string, string[]>();
  const usedKeys = new Set(targets.map((target) => target.targetKey));
  const counters = seedKindCounters(args.pageNumber, targets);

  for (const region of args.regions) {
    const explicitKeys = region.targetBlockIds.filter((key) => usedKeys.has(key));
    if (explicitKeys.length > 0) {
      regionTargetKeys.set(region.regionId, explicitKeys);
      continue;
    }

    if (isHugeRegion(region)) {
      const contained = findBestContainedTextTarget(region, targets);
      if (contained) {
        regionTargetKeys.set(region.regionId, [contained.targetKey]);
        maybePromoteTargetKind(contained, region);
        continue;
      }
    }

    const overlap = findBestOverlap(region, targets);
    if (overlap && overlap.score >= 0.32) {
      regionTargetKeys.set(region.regionId, [overlap.target.targetKey]);
      maybePromoteTargetKind(overlap.target, region);
      continue;
    }

    const kind = mapRegionKind(region.type);
    const next = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, next);
    const targetKey = `p${args.pageNumber}_${kind}_${String(next).padStart(3, "0")}`;
    const target: PageTarget = {
      targetKey,
      kind,
      label: region.label || `Region ${next}`,
      ...constrainedRegionBox(region),
      order: targets.length,
      source: "vision",
      confidence: 0.78,
    };
    targets.push(target);
    usedKeys.add(targetKey);
    regionTargetKeys.set(region.regionId, [targetKey]);
  }

  return {
    targets: targets.map((target, order) => ({ ...target, order })),
    regionTargetKeys,
  };
}

export function attachTargetKeysToAnalysis(
  analysis: PageAnalysis,
  targetKeysByRegion: Map<string, string[]>,
): PageAnalysis {
  return {
    ...analysis,
    importantRegions: analysis.importantRegions.map((region) => ({
      ...region,
      targetBlockIds: targetKeysByRegion.get(region.regionId) ?? [],
    })),
  };
}

function seedKindCounters(
  pageNumber: number,
  targets: PageTarget[],
): Map<PageTarget["kind"], number> {
  const counters = new Map<PageTarget["kind"], number>();
  for (const target of targets) {
    const prefix = `p${pageNumber}_${target.kind}_`;
    const n = target.targetKey.startsWith(prefix)
      ? Number(target.targetKey.slice(prefix.length))
      : NaN;
    const current = counters.get(target.kind) ?? 0;
    counters.set(
      target.kind,
      Number.isFinite(n) ? Math.max(current, n) : current + 1,
    );
  }
  return counters;
}

function findBestOverlap(
  region: ImportantRegion,
  targets: PageTarget[],
): { target: PageTarget; score: number } | null {
  let best: { target: PageTarget; score: number } | null = null;
  const regionBox = {
    x: region.box.x,
    y: region.box.y,
    width: region.box.width,
    height: region.box.height,
  };
  for (const target of targets) {
    const score = overlapScore(regionBox, target);
    if (!best || score > best.score) best = { target, score };
  }
  return best;
}

function overlapScore(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (intersection <= 0) return 0;
  const aArea = Math.max(0.0001, a.width * a.height);
  const bArea = Math.max(0.0001, b.width * b.height);
  const union = aArea + bArea - intersection;
  const iou = intersection / Math.max(0.0001, union);
  const containment = intersection / Math.min(aArea, bArea);
  return Math.max(iou, containment * 0.72);
}

function maybePromoteTargetKind(target: PageTarget, region: ImportantRegion) {
  const regionKind = mapRegionKind(region.type);
  if (
    target.source === "pdf_text" &&
    (target.kind === "paragraph" || target.kind === "region") &&
    (regionKind === "formula" ||
      regionKind === "table" ||
      regionKind === "diagram" ||
      regionKind === "example" ||
      regionKind === "key_point")
  ) {
    target.kind = regionKind;
    target.label = region.label || target.label;
    target.confidence = Math.max(target.confidence, 0.84);
  }
}

function isHugeRegion(region: ImportantRegion): boolean {
  const area = region.box.width * region.box.height;
  const diagramLike = region.type === "diagram" || region.type === "table";
  const areaLimit = diagramLike ? 0.38 : 0.22;
  return (
    area > areaLimit ||
    region.box.height > 0.42 ||
    (region.box.width > 0.78 && region.box.height > 0.22)
  );
}

function findBestContainedTextTarget(
  region: ImportantRegion,
  targets: PageTarget[],
): PageTarget | null {
  const candidates = targets
    .filter((target) => target.source === "pdf_text")
    .filter((target) => target.width * target.height < 0.18)
    .map((target) => ({
      target,
      score: containmentScore(region.box, target),
    }))
    .filter((item) => item.score > 0.35)
    .sort((a, b) => b.score - a.score || a.target.order - b.target.order);
  return candidates[0]?.target ?? null;
}

function containmentScore(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const bArea = Math.max(0.0001, b.width * b.height);
  return intersection / bArea;
}

function constrainedRegionBox(region: ImportantRegion): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const x = clamp01(region.box.x);
  const y = clamp01(region.box.y);
  const maxWidth =
    region.type === "diagram" || region.type === "table" ? 0.72 : 0.58;
  const maxHeight =
    region.type === "diagram" || region.type === "table" ? 0.32 : 0.16;
  const width = Math.min(clamp01(region.box.width), maxWidth, 1 - x);
  const height = Math.min(clamp01(region.box.height), maxHeight, 1 - y);
  return {
    x,
    y,
    width: Math.max(0.025, width),
    height: Math.max(0.018, height),
  };
}

function mapRegionKind(type: ImportantRegion["type"]): PageTarget["kind"] {
  return type;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}
