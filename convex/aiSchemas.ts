import { z } from "zod";

// ---------------------------------------------------------------------
// Schemas validating AI JSON output for page analysis.
// Used by both the Convex action and the frontend lesson player.
// ---------------------------------------------------------------------

export const BoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

// Convert Gemini's native detection format — box_2d = [ymin, xmin, ymax, xmax]
// as integers normalized to 0-1000 — into our 0..1 {x, y, width, height} box.
// Gemini localizes far more accurately in this trained format than in freeform
// fractional boxes, so prompts request box_2d and we normalize it here.
export function box2dToBox(
  box2d: unknown,
): { x: number; y: number; width: number; height: number } | undefined {
  if (!Array.isArray(box2d) || box2d.length !== 4) return undefined;
  const values = box2d.map((value) =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(1000, Math.max(0, value))
      : Number.NaN,
  );
  if (values.some(Number.isNaN)) return undefined;
  const [ymin, xmin, ymax, xmax] = values;
  return {
    x: Math.min(xmin, xmax) / 1000,
    y: Math.min(ymin, ymax) / 1000,
    width: Math.abs(xmax - xmin) / 1000,
    height: Math.abs(ymax - ymin) / 1000,
  };
}

export const ImportantRegionSchema = z.preprocess(
  (value) => {
    // Accept box_2d (preferred, requested by the prompt) or a legacy box
    // object; normalize to box so everything downstream stays unchanged.
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const raw = value as Record<string, unknown>;
      if (raw.box == null) {
        const box = box2dToBox(raw.box_2d);
        if (box) return { ...raw, box };
      }
    }
    return value;
  },
  z.object({
    regionId: z.string(),
    type: z.enum([
      "heading",
      "definition",
      "formula",
      "diagram",
      "table",
      "example",
      "key_point",
    ]),
    label: z.string(),
    targetBlockIds: z.array(z.string()).default([]),
    box: BoxSchema,
  }),
);

export const NarrationSegmentSchema = z.object({
  id: z.string(),
  text: z.string(),
  targetRegionIds: z.array(z.string()).default([]),
});

export const OverlayPlanItemSchema = z.object({
  type: z.enum([
    "pointer",
    "spotlight",
    "laser",
    "highlight",
    "circle",
    "arrow",
    "callout",
    "zoom",
    "dim-background",
    "quiz-popup",
  ]),
  segmentId: z.string(),
  targetRegionId: z.string(),
  text: z.string().nullable().optional(),
  animation: z.string().nullable().optional(),
});

export const QuizSchema = z.object({
  question: z.string(),
  choices: z.array(z.string()).min(2).max(6),
  answer: z.string(),
  explanation: z.string(),
});

export const PageAnalysisSchema = z.object({
  pageSummary: z.string(),
  teachingGoal: z.string().optional().default(""),
  difficulty: z
    .enum(["beginner", "intermediate", "advanced"])
    .optional()
    .default("beginner"),
  importantRegions: z.array(ImportantRegionSchema).default([]),
  narrationSegments: z.array(NarrationSegmentSchema).min(1),
  overlayPlan: z.array(OverlayPlanItemSchema).default([]),
  quiz: QuizSchema.optional(),
});

export const DocumentPageRoleSchema = z.object({
  pageNumber: z.number().int().positive(),
  title: z.string().default(""),
  role: z.string().default(""),
  keyVisibleContent: z.array(z.string()).default([]),
  dependsOnPages: z.array(z.number().int().positive()).default([]),
});

export const DocumentTeachingContextSchema = z.object({
  overallSummary: z.string().default(""),
  teachingStrategy: z.string().default(""),
  keyConcepts: z.array(z.string()).default([]),
  languageDirective: z.string().default(
    "Teach everything in English using clear, student-friendly explanations.",
  ),
  pageRoles: z.array(DocumentPageRoleSchema).default([]),
});

export type ImportantRegion = z.infer<typeof ImportantRegionSchema>;
export type NarrationSegment = z.infer<typeof NarrationSegmentSchema>;
export type OverlayPlanItem = z.infer<typeof OverlayPlanItemSchema>;
export type PageAnalysis = z.infer<typeof PageAnalysisSchema>;
export type Quiz = z.infer<typeof QuizSchema>;
export type DocumentPageRole = z.infer<typeof DocumentPageRoleSchema>;
export type DocumentTeachingContext = z.infer<typeof DocumentTeachingContextSchema>;

export interface PageTarget {
  targetKey: string;
  kind:
    | "heading"
    | "definition"
    | "formula"
    | "diagram"
    | "table"
    | "image"
    | "caption"
    | "example"
    | "key_point"
    | "paragraph"
    | "region";
  label: string;
  text?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  order: number;
  source: "pdf_text" | "vision" | "ai_region" | "ocr" | "fallback";
  confidence: number;
}

// ---------------------------------------------------------------------
// Runtime overlay (timed) — what the player actually renders.
// ---------------------------------------------------------------------
export interface TimedOverlay {
  id: string;
  overlayType:
    | "pointer"
    | "spotlight"
    | "laser"
    | "highlight"
    | "circle"
    | "arrow"
    | "callout"
    | "zoom"
    | "dim-background"
    | "quiz-popup";
  start: number;
  end: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  x2?: number;
  y2?: number;
  text?: string;
  targetBlockKeys?: string[];
  animation?: string;
}

export interface SegmentTiming {
  segmentId: string;
  start: number;
  end: number;
}

// ---------------------------------------------------------------------
// Teaching sketch: a step-by-step explanation the AI "writes/draws" on a board
// overlay, each step revealed in sync with its spoken narration — like a real
// teacher. Two board kinds:
//   - "derivation": stacked lines (KaTeX equations + labels) for working out math.
//   - "diagram": positioned elements (nodes, arrows, labels) on a 1000x600
//     canvas for drawing concepts and relationships.
// ---------------------------------------------------------------------
export const SKETCH_CANVAS_WIDTH = 1000;
export const SKETCH_CANVAS_HEIGHT = 600;

// --- Derivation board (stacked lines) ---
export const DerivationStepSchema = z
  .object({
    text: z.string().optional(), // short label, e.g. "Start from Newton's 2nd law"
    latex: z.string().optional(), // KaTeX for this line (JSON-escaped backslashes)
    say: z.string().min(1), // spoken explanation for this line
  })
  .refine((step) => Boolean(step.text?.trim() || step.latex?.trim()), {
    message: "Each derivation step must have text or latex.",
  });

// --- Diagram board (positioned elements revealed by step) ---
export const DiagramElementSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("node"),
    id: z.string(),
    x: z.number(),
    y: z.number(),
    width: z.number().optional(),
    height: z.number().optional(),
    label: z.string(),
    shape: z.enum(["rect", "ellipse"]).optional(),
  }),
  z.object({
    kind: z.literal("text"),
    id: z.string(),
    x: z.number(),
    y: z.number(),
    content: z.string(),
    emphasis: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("latex"),
    id: z.string(),
    x: z.number(),
    y: z.number(),
    tex: z.string(),
  }),
  z.object({
    kind: z.literal("arrow"),
    id: z.string(),
    x1: z.number(),
    y1: z.number(),
    x2: z.number(),
    y2: z.number(),
    label: z.string().optional(),
  }),
  z.object({
    kind: z.literal("line"),
    id: z.string(),
    x1: z.number(),
    y1: z.number(),
    x2: z.number(),
    y2: z.number(),
  }),
]);

export const DiagramStepSchema = z.object({
  say: z.string().min(1),
  // Element ids that appear during this step (the diagram builds up).
  revealIds: z.array(z.string()).default([]),
});

export const TeachingSketchSchema = z.object({
  title: z.string().min(1),
  board: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("derivation"),
      steps: z.array(DerivationStepSchema).min(1).max(12),
    }),
    z.object({
      kind: z.literal("diagram"),
      elements: z.array(DiagramElementSchema).min(1).max(40),
      steps: z.array(DiagramStepSchema).min(1).max(12),
    }),
  ]),
});

export type DerivationStep = z.infer<typeof DerivationStepSchema>;
export type DiagramElement = z.infer<typeof DiagramElementSchema>;
export type DiagramStep = z.infer<typeof DiagramStepSchema>;
export type TeachingSketch = z.infer<typeof TeachingSketchSchema>;

// Client-playable: each step enriched with its synthesized voice clip.
export interface PlayableDerivationStep extends DerivationStep {
  audioUrl?: string;
  duration?: number;
}
export interface PlayableDiagramStep extends DiagramStep {
  audioUrl?: string;
  duration?: number;
}
export type PlayableSketch = {
  title: string;
  board:
    | { kind: "derivation"; steps: PlayableDerivationStep[] }
    | {
        kind: "diagram";
        elements: DiagramElement[];
        steps: PlayableDiagramStep[];
      };
};
