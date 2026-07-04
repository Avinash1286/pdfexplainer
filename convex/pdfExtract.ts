"use node";

import { PDFDocument } from "pdf-lib";
import type { PageTarget } from "./aiSchemas";

type TextBlockType =
  | "heading"
  | "paragraph"
  | "caption"
  | "table"
  | "formula"
  | "unknown";

interface PdfTextItem {
  str?: string;
  width?: number;
  height?: number;
  transform?: number[];
}

interface RawTextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface TextLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontHeight: number;
}

type TypedTextLine = TextLine & { blockType: TextBlockType };
type PdfJsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjsModulePromise: Promise<PdfJsModule> | null = null;

export interface ExtractedTextBlock {
  blockKey: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  blockType: TextBlockType;
  targetKind: PageTarget["kind"];
  confidence: number;
  order: number;
}

export interface PdfPageSize {
  pageNumber: number;
  width: number;
  height: number;
}

export interface ExtractPageTextResult {
  pageNumber: number;
  width: number;
  height: number;
  blocks: ExtractedTextBlock[];
  targets: PageTarget[];
}

export async function readPdfPageSizes(args: {
  pdfBase64: string;
}): Promise<PdfPageSize[]> {
  const source = await PDFDocument.load(Buffer.from(args.pdfBase64, "base64"), {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  return source.getPages().map((page, index) => {
    const size = page.getSize();
    return {
      pageNumber: index + 1,
      width: size.width,
      height: size.height,
    };
  });
}

export async function extractPageTextTargets(args: {
  pdfBase64: string;
  pageNumber: number;
}): Promise<ExtractPageTextResult> {
  await ensurePdfJsNodePolyfills();
  await ensurePdfJsWorkerLoaded();
  const pdfjs = await importPdfJs();
  const data = new Uint8Array(Buffer.from(args.pdfBase64, "base64"));
  const loadingTask = pdfjs.getDocument({
    data,
    disableFontFace: true,
    isImageDecoderSupported: false,
    isOffscreenCanvasSupported: false,
    useWorkerFetch: false,
    // We only need text geometry, not glyph rendering. Suppress pdf.js's
    // "standardFontDataUrl" / font-recovery warnings (verbosity 0 = errors only).
    verbosity: 0,
  });

  try {
    const pdf = await loadingTask.promise;
    const page = await pdf.getPage(args.pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const textContent = await page.getTextContent({
      disableNormalization: false,
      includeMarkedContent: false,
    });

    const rawItems = extractRawItems(
      pdfjs.Util,
      viewport.transform,
      textContent.items,
    );
    const lines = buildLines(rawItems);
    const blocks = buildBlocks(lines, args.pageNumber, viewport.width, viewport.height);
    const targets = blocks.map((block) => blockToTarget(block));

    await pdf.destroy();
    return {
      pageNumber: args.pageNumber,
      width: viewport.width,
      height: viewport.height,
      blocks,
      targets,
    };
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      /* ignore cleanup failures */
    }
  }
}

async function ensurePdfJsNodePolyfills(): Promise<void> {
  // Convex cannot bundle native canvas modules. pdf.js text extraction only
  // needs lightweight geometry globals, so install small polyfills before
  // loading pdf.js and avoid importing `canvas` entirely.
  if (!globalThis.DOMMatrix) {
    globalThis.DOMMatrix = SimpleDOMMatrix as unknown as typeof DOMMatrix;
  }
  if (!globalThis.ImageData) {
    globalThis.ImageData = SimpleImageData as unknown as typeof ImageData;
  }
  if (!globalThis.Path2D) {
    globalThis.Path2D = SimplePath2D as unknown as typeof Path2D;
  }
}

async function ensurePdfJsWorkerLoaded(): Promise<void> {
  const pdfjsGlobal = globalThis as typeof globalThis & {
    pdfjsWorker?: { WorkerMessageHandler?: unknown };
  };
  if (pdfjsGlobal.pdfjsWorker?.WorkerMessageHandler) return;
  await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
}

async function importPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsModulePromise) {
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      const message = args.map(String).join(" ");
      if (
        message.includes('Cannot load "@napi-rs/canvas" package') ||
        message.includes("Cannot polyfill `DOMMatrix`") ||
        message.includes("Cannot polyfill `ImageData`") ||
        message.includes("Cannot polyfill `Path2D`")
      ) {
        return;
      }
      originalWarn(...args);
    };

    pdfjsModulePromise = import("pdfjs-dist/legacy/build/pdf.mjs").finally(() => {
      console.warn = originalWarn;
    });
  }

  return await pdfjsModulePromise;
}

class SimpleDOMMatrix {
  a = 1;
  b = 0;
  c = 0;
  d = 1;
  e = 0;
  f = 0;
  m11 = 1;
  m12 = 0;
  m21 = 0;
  m22 = 1;
  m41 = 0;
  m42 = 0;
  is2D = true;
  isIdentity = true;

  constructor(init?: number[] | Float32Array | Float64Array) {
    if (init && init.length >= 6) {
      this.a = Number(init[0]) || 0;
      this.b = Number(init[1]) || 0;
      this.c = Number(init[2]) || 0;
      this.d = Number(init[3]) || 0;
      this.e = Number(init[4]) || 0;
      this.f = Number(init[5]) || 0;
      this.syncAliases();
    }
  }

  multiplySelf(other?: SimpleDOMMatrix | number[]) {
    const m = other instanceof SimpleDOMMatrix ? other : new SimpleDOMMatrix(other);
    const a = this.a * m.a + this.c * m.b;
    const b = this.b * m.a + this.d * m.b;
    const c = this.a * m.c + this.c * m.d;
    const d = this.b * m.c + this.d * m.d;
    const e = this.a * m.e + this.c * m.f + this.e;
    const f = this.b * m.e + this.d * m.f + this.f;
    this.a = a;
    this.b = b;
    this.c = c;
    this.d = d;
    this.e = e;
    this.f = f;
    this.syncAliases();
    return this;
  }

  preMultiplySelf(other?: SimpleDOMMatrix | number[]) {
    const left = other instanceof SimpleDOMMatrix ? other : new SimpleDOMMatrix(other);
    const result = left.multiply(new SimpleDOMMatrix(this.toFloat64Array()));
    this.a = result.a;
    this.b = result.b;
    this.c = result.c;
    this.d = result.d;
    this.e = result.e;
    this.f = result.f;
    this.syncAliases();
    return this;
  }

  multiply(other?: SimpleDOMMatrix | number[]) {
    return new SimpleDOMMatrix(this.toFloat64Array()).multiplySelf(other);
  }

  translate(x = 0, y = 0) {
    return new SimpleDOMMatrix(this.toFloat64Array()).translateSelf(x, y);
  }

  translateSelf(x = 0, y = 0) {
    this.e += Number(x) || 0;
    this.f += Number(y) || 0;
    this.syncAliases();
    return this;
  }

  scale(scaleX = 1, scaleY = scaleX) {
    return new SimpleDOMMatrix(this.toFloat64Array()).scaleSelf(scaleX, scaleY);
  }

  scaleSelf(scaleX = 1, scaleY = scaleX) {
    this.a *= Number(scaleX) || 1;
    this.b *= Number(scaleX) || 1;
    this.c *= Number(scaleY) || 1;
    this.d *= Number(scaleY) || 1;
    this.syncAliases();
    return this;
  }

  invertSelf() {
    const det = this.a * this.d - this.b * this.c;
    if (Math.abs(det) < 1e-12) {
      this.a = this.b = this.c = this.d = this.e = this.f = NaN;
      this.syncAliases();
      return this;
    }
    const a = this.d / det;
    const b = -this.b / det;
    const c = -this.c / det;
    const d = this.a / det;
    const e = (this.c * this.f - this.d * this.e) / det;
    const f = (this.b * this.e - this.a * this.f) / det;
    this.a = a;
    this.b = b;
    this.c = c;
    this.d = d;
    this.e = e;
    this.f = f;
    this.syncAliases();
    return this;
  }

  toFloat64Array() {
    return new Float64Array([this.a, this.b, this.c, this.d, this.e, this.f]);
  }

  private syncAliases() {
    this.m11 = this.a;
    this.m12 = this.b;
    this.m21 = this.c;
    this.m22 = this.d;
    this.m41 = this.e;
    this.m42 = this.f;
    this.isIdentity =
      this.a === 1 &&
      this.b === 0 &&
      this.c === 0 &&
      this.d === 1 &&
      this.e === 0 &&
      this.f === 0;
  }
}

class SimpleImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;

  constructor(widthOrData: number | Uint8ClampedArray, width: number, height?: number) {
    if (typeof widthOrData === "number") {
      this.width = widthOrData;
      this.height = width;
      this.data = new Uint8ClampedArray(this.width * this.height * 4);
    } else {
      this.data = widthOrData;
      this.width = width;
      this.height = height ?? 0;
    }
  }
}

class SimplePath2D {
  constructor() {}
  addPath() {}
  closePath() {}
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  rect() {}
  roundRect() {}
  ellipse() {}
  arc() {}
}

function extractRawItems(
  util: { transform: (m1: number[], m2: number[]) => number[] },
  viewportTransform: number[],
  items: unknown[],
): RawTextItem[] {
  const out: RawTextItem[] = [];
  for (const item of items) {
    if (!isPdfTextItem(item)) continue;
    const text = normalizeWhitespace(item.str ?? "");
    if (!text) continue;

    const tx = util.transform(viewportTransform, item.transform);
    const width = Math.max(1, Math.abs(item.width ?? 0));
    const transformedHeight = Math.hypot(tx[2] ?? 0, tx[3] ?? 0);
    const height = Math.max(1, transformedHeight || Math.abs(item.height ?? 0));
    const x = finiteOrZero(tx[4]);
    const baselineY = finiteOrZero(tx[5]);
    const y = baselineY - height;

    if (width <= 0 || height <= 0) continue;
    out.push({ text, x, y, width, height });
  }
  return out
    .filter((item) => item.x >= -2 && item.y >= -2)
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

function buildLines(items: RawTextItem[]): TextLine[] {
  if (items.length === 0) return [];
  const medianHeight = median(items.map((item) => item.height)) || 10;
  const yTolerance = Math.max(2.5, medianHeight * 0.55);
  const lines: RawTextItem[][] = [];

  for (const item of items) {
    const centerY = item.y + item.height / 2;
    const existing = lines.find((line) => {
      const lineCenter =
        line.reduce((sum, current) => sum + current.y + current.height / 2, 0) /
        line.length;
      return Math.abs(lineCenter - centerY) <= yTolerance;
    });
    if (existing) existing.push(item);
    else lines.push([item]);
  }

  return lines
    .map((line) => {
      const sorted = line.sort((a, b) => a.x - b.x);
      const rect = unionRects(sorted);
      return {
        text: joinLineText(sorted),
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        fontHeight: median(sorted.map((item) => item.height)) || rect.height,
      };
    })
    .filter((line) => line.text.length > 0)
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

function buildBlocks(
  lines: TextLine[],
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
): ExtractedTextBlock[] {
  if (lines.length === 0) {
    return [
      {
        blockKey: `p${pageNumber}_region_001`,
        text: `Page ${pageNumber}`,
        x: 0.08,
        y: 0.08,
        width: 0.84,
        height: 0.84,
        blockType: "unknown",
        targetKind: "region",
        confidence: 0.35,
        order: 0,
      },
    ];
  }

  const medianLineHeight = median(lines.map((line) => line.fontHeight)) || 10;
  const typedLines = lines.map((line) => ({
    ...line,
    blockType: classifyLine(line, medianLineHeight, pageHeight),
  }));

  const groups: TypedTextLine[][] = [];
  for (const line of typedLines) {
    const previousGroup = groups.at(-1);
    const previousLine = previousGroup?.at(-1);
    if (!previousGroup || !previousLine || shouldStartNewBlock(previousLine, line)) {
      groups.push([line]);
    } else {
      previousGroup.push(line);
    }
  }

  const refinedGroups = groups.flatMap((group) =>
    splitOversizedTextGroup(group, pageHeight),
  );

  const counters = new Map<PageTarget["kind"], number>();
  return refinedGroups
    .map((group, order) => {
      const rect = unionRects(group);
      const text = group.map((line) => line.text).join(" ");
      const blockType = chooseBlockType(group.map((line) => line.blockType), text);
      const targetKind = targetKindForBlock(blockType, text);
      const count = (counters.get(targetKind) ?? 0) + 1;
      counters.set(targetKind, count);
      const normalized = normalizeRect(rect, pageWidth, pageHeight);

      return {
        blockKey: `p${pageNumber}_${targetKind}_${String(count).padStart(3, "0")}`,
        text: text.trim(),
        x: normalized.x,
        y: normalized.y,
        width: normalized.width,
        height: normalized.height,
        blockType,
        targetKind,
        confidence: confidenceForBlock(blockType),
        order,
      };
    })
    .filter((block) => block.width > 0.002 && block.height > 0.002);
}

function isPdfTextItem(item: unknown): item is Required<PdfTextItem> {
  if (!item || typeof item !== "object") return false;
  const candidate = item as PdfTextItem;
  return (
    typeof candidate.str === "string" &&
    Array.isArray(candidate.transform) &&
    candidate.transform.length >= 6
  );
}

function shouldStartNewBlock(
  previous: TextLine & { blockType: TextBlockType },
  current: TextLine & { blockType: TextBlockType },
): boolean {
  const previousBottom = previous.y + previous.height;
  const verticalGap = current.y - previousBottom;
  const lineHeight = Math.max(previous.height, current.height, 1);
  const leftShift = Math.abs(current.x - previous.x);
  const specialCurrent =
    current.blockType === "heading" ||
    current.blockType === "caption" ||
    current.blockType === "formula";
  const specialPrevious =
    previous.blockType === "heading" ||
    previous.blockType === "caption" ||
    previous.blockType === "formula";

  if (looksLikeListStart(current.text)) return true;
  if (specialCurrent || specialPrevious) return true;
  if (verticalGap > Math.max(8, lineHeight * 1.35)) return true;
  // Suppress the indentation-based break when the previous line opened a
  // bullet/numbered list item. Hanging-indent continuations of a single
  // list item must stay attached to the bullet so the spotlight covers the
  // whole bullet, not just its first visual line.
  const previousIsListStart = looksLikeListStart(previous.text);
  if (!previousIsListStart && leftShift > 48 && current.text.length < 90) {
    return true;
  }
  return false;
}

function splitOversizedTextGroup(
  group: TypedTextLine[],
  pageHeight: number,
): TypedTextLine[][] {
  if (group.length <= 2) return [group];
  // If the group itself is a single bullet item, never split it mid-item.
  // We give it a much taller height budget and skip the sentence-end split
  // so a 4-line wrapped bullet stays as one block.
  const groupStartsWithList =
    group.length > 0 && looksLikeListStart(group[0].text);
  const heightBudget = groupStartsWithList ? 0.18 : 0.12;
  const subHeightBudget = groupStartsWithList ? 0.14 : 0.08;

  const rect = unionRects(group);
  const tall = rect.height / Math.max(1, pageHeight) > heightBudget;
  const longText = group.map((line) => line.text).join(" ").length > 240;
  if (!tall && !longText) return [group];

  const chunks: TypedTextLine[][] = [];
  let current: TypedTextLine[] = [];
  for (const line of group) {
    // Only break on a new list item when the *current* line opens a bullet
    // (handled above by shouldStartNewBlock too, but we keep this for the
    // multi-bullet "soft" group case).
    if (current.length > 0 && looksLikeListStart(line.text)) {
      chunks.push(current);
      current = [];
    }
    current.push(line);
    const currentText = current.map((item) => item.text).join(" ");
    const currentRect = unionRects(current);
    const currentTall = currentRect.height / Math.max(1, pageHeight) > subHeightBudget;
    // Inside a single bullet, do NOT split on sentence punctuation — list
    // items often contain multiple sentences and we want the whole bullet
    // to stay together.
    const allowPunctuationSplit = !groupStartsWithList;
    const punctuationBoundary =
      allowPunctuationSplit && /[.!?]\s*$/.test(currentText);
    if (current.length >= 2 && (currentTall || punctuationBoundary)) {
      chunks.push(current);
      current = [];
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.length > 0 ? chunks : [group];
}

function classifyLine(
  line: TextLine,
  medianLineHeight: number,
  pageHeight: number,
): TextBlockType {
  const text = line.text.trim();
  if (!text) return "unknown";
  if (/^(fig\.?|figure|table|caption)\s+\d*[:.-]/i.test(text)) return "caption";
  if (looksLikeFormula(text)) return "formula";

  const highOnPage = line.y / Math.max(1, pageHeight) < 0.28;
  const bigText = line.fontHeight >= medianLineHeight * 1.2;
  const concise = text.length <= 110;
  const sentenceLike = /[.!?]\s*$/.test(text) && text.split(/\s+/).length > 8;
  if ((highOnPage || bigText) && concise && !sentenceLike) return "heading";

  if (looksLikeTableLine(text)) return "table";
  return "paragraph";
}

function chooseBlockType(types: TextBlockType[], text: string): TextBlockType {
  if (types.includes("heading")) return "heading";
  if (types.every((type) => type === "formula")) return "formula";
  if (types.includes("caption")) return "caption";
  if (types.filter((type) => type === "table").length >= Math.ceil(types.length / 2)) {
    return "table";
  }
  if (looksLikeFormula(text)) return "formula";
  return "paragraph";
}

function targetKindForBlock(
  blockType: TextBlockType,
  text: string,
): PageTarget["kind"] {
  if (blockType === "heading") return "heading";
  if (blockType === "formula") return "formula";
  if (blockType === "caption") return "caption";
  if (blockType === "table") return "table";
  if (looksLikeDefinition(text)) return "definition";
  return "paragraph";
}

function blockToTarget(block: ExtractedTextBlock): PageTarget {
  return {
    targetKey: block.blockKey,
    kind: block.targetKind,
    label: labelForBlock(block),
    text: block.text,
    x: block.x,
    y: block.y,
    width: block.width,
    height: block.height,
    order: block.order,
    source: "pdf_text",
    confidence: block.confidence,
  };
}

function labelForBlock(block: ExtractedTextBlock): string {
  const visible = block.text.replace(/\s+/g, " ").trim();
  if (!visible) return `Text block ${block.order + 1}`;
  return visible.length > 72 ? `${visible.slice(0, 69)}...` : visible;
}

function confidenceForBlock(blockType: TextBlockType): number {
  switch (blockType) {
    case "heading":
    case "paragraph":
      return 0.9;
    case "caption":
    case "formula":
    case "table":
      return 0.82;
    default:
      return 0.5;
  }
}

function joinLineText(items: RawTextItem[]): string {
  let out = "";
  let previous: RawTextItem | null = null;
  for (const item of items) {
    if (!previous) {
      out = item.text;
    } else {
      const gap = item.x - (previous.x + previous.width);
      out += gap > Math.max(2, previous.height * 0.25) ? ` ${item.text}` : item.text;
    }
    previous = item;
  }
  return normalizeWhitespace(out);
}

function looksLikeFormula(text: string): boolean {
  const compact = text.replace(/\s+/g, "");
  if (compact.length < 2) return false;
  const mathChars = compact.match(/[=+\-*/^√∑∫≈≤≥≠±∞<>()[\]{}]|\\frac|\\sum|\\int/g);
  const letters = compact.match(/[A-Za-z]/g);
  const digits = compact.match(/\d/g);
  const mathScore = (mathChars?.length ?? 0) + (digits?.length ?? 0) * 0.35;
  const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
  return mathScore >= 2.5 && (wordCount <= 12 || (letters?.length ?? 0) <= 18);
}

function looksLikeTableLine(text: string): boolean {
  const numbers = text.match(/\d+(?:\.\d+)?/g)?.length ?? 0;
  const words = text.match(/[A-Za-z]+/g)?.length ?? 0;
  const spacedColumns = /\S\s{2,}\S/.test(text);
  return numbers >= 2 && (spacedColumns || numbers >= words);
}

function looksLikeListStart(text: string): boolean {
  return /^\s*(?:[•·▪▫‣⁃*-]|\(?[0-9]+[.)]|\(?[A-Za-z][.)])\s+/.test(text);
}

function looksLikeDefinition(text: string): boolean {
  const firstSentence = text.split(/[.!?]/)[0] ?? text;
  return (
    firstSentence.length <= 140 &&
    /^[A-Z][A-Za-z0-9 ()/-]{2,60}:\s+\S/.test(firstSentence)
  );
}

function unionRects(rects: Array<{ x: number; y: number; width: number; height: number }>) {
  const x1 = Math.min(...rects.map((r) => r.x));
  const y1 = Math.min(...rects.map((r) => r.y));
  const x2 = Math.max(...rects.map((r) => r.x + r.width));
  const y2 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function normalizeRect(
  rect: { x: number; y: number; width: number; height: number },
  pageWidth: number,
  pageHeight: number,
) {
  const x = clamp01(rect.x / Math.max(1, pageWidth));
  const y = clamp01(rect.y / Math.max(1, pageHeight));
  const maxWidth = Math.max(0, 1 - x);
  const maxHeight = Math.max(0, 1 - y);
  return {
    x,
    y,
    width: Math.min(maxWidth, clamp01(rect.width / Math.max(1, pageWidth))),
    height: Math.min(maxHeight, clamp01(rect.height / Math.max(1, pageHeight))),
  };
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function finiteOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}
