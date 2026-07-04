import { z } from "zod";

export const NormalizedBoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

export const PageTargetSchema = z.object({
  targetKey: z.string().min(1),
  kind: z.enum([
    "heading",
    "definition",
    "formula",
    "diagram",
    "table",
    "image",
    "caption",
    "example",
    "key_point",
    "paragraph",
    "region",
  ]),
  label: z.string().min(1),
  text: z.string().optional(),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
  order: z.number(),
  source: z.enum(["pdf_text", "vision", "ai_region", "ocr", "fallback"]),
  confidence: z.number().min(0).max(1),
});

const SpeechActionSchema = z.object({
  type: z.literal("speech"),
  id: z.string().min(1),
  text: z.string().trim().min(1),
  targetIds: z.array(z.string()).optional(),
  audioUrl: z.string().optional(),
  duration: z.number().positive().optional(),
});

const TargetActionSchema = z.object({
  type: z.enum([
    "spotlight",
    "laser",
    "highlight",
    "circle",
    "callout",
    "zoom",
  ]),
  id: z.string().min(1),
  targetId: z.string().min(1),
  text: z.string().optional(),
  color: z.string().optional(),
  dimness: z.number().min(0).max(1).optional(),
  scale: z.number().positive().optional(),
});

const ArrowActionSchema = z.object({
  type: z.literal("arrow"),
  id: z.string().min(1),
  fromTargetId: z.string().optional(),
  toTargetId: z.string().min(1),
});

const QuizGateActionSchema = z.object({
  type: z.literal("quiz_gate"),
  id: z.string().min(1),
  quizId: z.string().min(1),
});

const VisualizationConfigSchema = z.record(z.string(), z.unknown());

const VisualizationSetActionSchema = z.object({
  type: z.literal("visualization_set"),
  id: z.string().min(1),
  config: VisualizationConfigSchema,
});

const VisualizationFocusActionSchema = z.object({
  type: z.enum([
    "visualization_reveal",
    "visualization_focus",
    "visualization_clear",
  ]),
  id: z.string().min(1),
  elementIds: z.array(z.string()).default([]),
  stepId: z.string().optional(),
});

const WhiteboardActionSchema = z.object({
  type: z.enum([
    "whiteboard_open",
    "whiteboard_draw_text",
    "whiteboard_draw_latex",
    "whiteboard_draw_shape",
    "whiteboard_draw_line",
    "whiteboard_draw_chart",
    "whiteboard_draw_table",
    "whiteboard_draw_code",
    "whiteboard_edit_code",
    "whiteboard_clear",
    "whiteboard_close",
  ]),
  id: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

const WidgetActionSchema = z.object({
  type: z.enum([
    "widget_highlight",
    "widget_set_state",
    "widget_annotation",
    "widget_reveal",
  ]),
  id: z.string().min(1),
  selector: z.string().optional(),
  text: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

export const TeachingActionSchema = z.union([
  SpeechActionSchema,
  TargetActionSchema,
  ArrowActionSchema,
  QuizGateActionSchema,
  VisualizationSetActionSchema,
  VisualizationFocusActionSchema,
  WhiteboardActionSchema,
  WidgetActionSchema,
]);

export const SceneActionListSchema = z.array(TeachingActionSchema).min(1);

export const LessonPlanSceneSchema = z.object({
  type: z.enum([
    "pdf_page",
    "visualization",
    "whiteboard",
    "quiz",
    "interactive",
    "summary",
  ]),
  pageNumber: z.number().int().positive().optional(),
  afterPageNumber: z.number().int().positive().optional(),
  title: z.string().min(1),
  objective: z.string().min(1),
  sourcePageNumbers: z.array(z.number().int().positive()).default([]),
  widgetType: z
    .enum(["simulation", "diagram", "code", "game", "visualization3d"])
    .optional(),
});

export const LessonPlanSchema = z.object({
  languageDirective: z.string().min(1),
  scenes: z.array(LessonPlanSceneSchema).min(1),
});

export type TeachingAction = z.infer<typeof TeachingActionSchema>;

export function validateActionTargets(
  actions: TeachingAction[],
  validTargetIds: Set<string>,
): string[] {
  const errors: string[] = [];
  for (const action of actions) {
    if (action.type === "speech") {
      for (const targetId of action.targetIds ?? []) {
        if (!validTargetIds.has(targetId)) {
          errors.push(`${action.id} references unknown target ${targetId}`);
        }
      }
      continue;
    }
    if (action.type === "arrow") {
      if (action.fromTargetId && !validTargetIds.has(action.fromTargetId)) {
        errors.push(`${action.id} references unknown target ${action.fromTargetId}`);
      }
      if (!validTargetIds.has(action.toTargetId)) {
        errors.push(`${action.id} references unknown target ${action.toTargetId}`);
      }
      continue;
    }
    if (
      action.type === "spotlight" ||
      action.type === "laser" ||
      action.type === "highlight" ||
      action.type === "circle" ||
      action.type === "callout" ||
      action.type === "zoom"
    ) {
      if (!validTargetIds.has(action.targetId)) {
        errors.push(`${action.id} references unknown target ${action.targetId}`);
      }
    }
  }
  return errors;
}
