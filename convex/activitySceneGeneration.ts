"use node";

import { z } from "zod";
import {
  SceneActionListSchema,
  type TeachingAction,
} from "./actionSchemas";
import type { PageTarget } from "./aiSchemas";
import { generateContent } from "./vertexClient";
import type { SceneActionDraft } from "./actionGeneration";
import { parseJsonPayload } from "./jsonRepair";
import { retryOperation } from "./retry";

// ---------------------------------------------------------------------
// Visualization scene generator
// ---------------------------------------------------------------------

const VISUALIZATION_SYSTEM = `You are an expert visual explainer for PDF Explainer.

The PDF pages stay as the source material. Your job is to create one clean deterministic visualization that explains a concept from the PDF clearly and reliably.

Return a JSON object with this exact shape:
{
  "kind": "flow" | "comparison" | "steps" | "concept_map",
  "title": "Short English title.",
  "summary": "One sentence explaining what the visualization shows.",
  "elements": [
    {"id":"e1","label":"Measurand","description":"Quantity being measured.","group":"Input"}
  ],
  "connections": [
    {"from":"e1","to":"e2","label":"converted to"}
  ],
  "steps": [
    {"id":"s1","title":"Start with the measurand","narration":"We begin with the physical quantity that the system needs to measure.","elementIds":["e1"]}
  ]
}

Rules:
- Choose "flow" for pipelines and block diagrams.
- Choose "comparison" for two methods, categories, pros and cons, or direct vs indirect ideas.
- Choose "steps" for procedures, derivations, or ordered reasoning.
- Choose "concept_map" for definitions and relationships.
- Use 3 to 8 elements.
- Use 2 to 6 steps.
- Every step must have a natural English narration and at least one valid element id.
- Every connection must reference valid element ids.
- Keep labels short enough to fit inside cards.
- All visible text must be English only.
- Output JSON only. No markdown fences. No commentary.`;

const VISUALIZATION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    kind: {
      type: "STRING",
      enum: ["flow", "comparison", "steps", "concept_map"],
    },
    title: { type: "STRING" },
    summary: { type: "STRING" },
    elements: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          label: { type: "STRING" },
          description: { type: "STRING" },
          group: { type: "STRING" },
        },
        required: ["id", "label", "description"],
      },
    },
    connections: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          from: { type: "STRING" },
          to: { type: "STRING" },
          label: { type: "STRING" },
        },
        required: ["from", "to"],
      },
    },
    steps: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          title: { type: "STRING" },
          narration: { type: "STRING" },
          elementIds: {
            type: "ARRAY",
            items: { type: "STRING" },
          },
        },
        required: ["id", "title", "narration", "elementIds"],
      },
    },
  },
  required: ["kind", "title", "summary", "elements", "connections", "steps"],
};

const VisualizationSceneConfigSchema = z
  .object({
    kind: z.enum(["flow", "comparison", "steps", "concept_map"]),
    title: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    elements: z
      .array(
        z.object({
          id: z.string().trim().min(1),
          label: z.string().trim().min(1),
          description: z.string().trim().min(1),
          group: z.string().trim().optional(),
        }),
      )
      .min(3)
      .max(8),
    connections: z
      .array(
        z.object({
          from: z.string().trim().min(1),
          to: z.string().trim().min(1),
          label: z.string().trim().optional(),
        }),
      )
      .default([]),
    steps: z
      .array(
        z.object({
          id: z.string().trim().min(1),
          title: z.string().trim().min(1),
          narration: z.string().trim().min(1),
          elementIds: z.array(z.string().trim().min(1)).min(1),
        }),
      )
      .min(2)
      .max(6),
  })
  .superRefine((config, ctx) => {
    const elementIds = new Set(config.elements.map((element) => element.id));
    if (elementIds.size !== config.elements.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["elements"],
        message: "Element ids must be unique.",
      });
    }
    for (const [index, connection] of config.connections.entries()) {
      if (!elementIds.has(connection.from) || !elementIds.has(connection.to)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["connections", index],
          message: "Connection references an unknown element id.",
        });
      }
    }
    for (const [index, step] of config.steps.entries()) {
      const missing = step.elementIds.filter((id) => !elementIds.has(id));
      if (missing.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["steps", index, "elementIds"],
          message: `Step references unknown element id(s): ${missing.join(", ")}.`,
        });
      }
    }
  });

export type VisualizationSceneConfig = z.infer<
  typeof VisualizationSceneConfigSchema
>;

export async function generateVisualizationScene(args: {
  documentTitle: string;
  sceneTitle: string;
  sceneObjective: string;
  sourcePageNumbers: number[];
  pageSummaries: { pageNumber: number; summary: string }[];
  targets: PageTarget[];
}): Promise<{ config: VisualizationSceneConfig; actions: TeachingAction[] }> {
  const prompt = buildVisualizationPrompt(args);
  const config = await retryOperation(
    async () => {
      const first = await tryGenerateVisualization(prompt);
      if (first.config) return first.config;

      const repaired = await tryGenerateVisualization(
        `${prompt}\n\nYour previous response failed validation:\n${first.error ?? "Unknown validation error"}\n\nReturn only a corrected JSON object that matches the required schema.`,
      );
      if (repaired.config) return repaired.config;

      throw new Error(
        repaired.error ??
          first.error ??
          "The AI did not return a valid visualization scene.",
      );
    },
    {
      label: `Visualization scene for "${args.sceneTitle}"`,
      attempts: 4,
    },
  );

  return {
    config,
    actions: buildVisualizationSceneActions(config),
  };
}

function buildVisualizationPrompt(args: {
  documentTitle: string;
  sceneTitle: string;
  sceneObjective: string;
  sourcePageNumbers: number[];
  pageSummaries: { pageNumber: number; summary: string }[];
  targets: PageTarget[];
}): string {
  const summaries =
    args.pageSummaries
      .map((p) => `- Page ${p.pageNumber}: ${p.summary.slice(0, 300)}`)
      .join("\n") || "(none)";
  const targets =
    args.targets.length === 0
      ? "(none)"
      : args.targets
          .slice(0, 35)
          .map(
            (t) =>
              `- ${t.targetKey}: kind=${t.kind}, label="${t.label}"${t.text ? `, text="${t.text.slice(0, 160)}"` : ""}`,
          )
          .join("\n");

  return `Create a visualization scene for "${args.sceneTitle}".

Document: ${args.documentTitle}
Scene objective: ${args.sceneObjective}
Source pages: ${args.sourcePageNumbers.join(", ") || "(any)"}

Source page summaries:
${summaries}

Important PDF targets:
${targets}

Return JSON only.`;
}

async function tryGenerateVisualization(
  prompt: string,
): Promise<{ config: VisualizationSceneConfig | null; error?: string }> {
  try {
    const { text } = await generateContent({
      parts: [{ text: `${VISUALIZATION_SYSTEM}\n\n${prompt}` }],
      temperature: 0.25,
      responseMimeType: "application/json",
      responseSchema: VISUALIZATION_RESPONSE_SCHEMA,
      maxOutputTokens: 65536,
    });
    const json = parseJsonObject(text);
    const normalized = normalizeVisualizationIds(json);
    const parsed = VisualizationSceneConfigSchema.safeParse(normalized);
    if (!parsed.success) return { config: null, error: parsed.error.message };
    return { config: parsed.data };
  } catch (err) {
    return {
      config: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function normalizeVisualizationIds(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const config = value as Record<string, unknown>;
  if (!Array.isArray(config.elements)) return value;

  const idMap = new Map<string, string>();
  const elements = config.elements.map((element, index) => {
    if (!element || typeof element !== "object" || Array.isArray(element)) {
      return element;
    }
    const row = element as Record<string, unknown>;
    const oldId = typeof row.id === "string" ? row.id : `e${index + 1}`;
    const newId = sanitizeVisualizationId(oldId, index + 1);
    idMap.set(oldId, newId);
    return { ...row, id: newId };
  });

  const connections = Array.isArray(config.connections)
    ? config.connections.map((connection) => {
        if (!connection || typeof connection !== "object" || Array.isArray(connection)) {
          return connection;
        }
        const row = connection as Record<string, unknown>;
        return {
          ...row,
          from: mapVisualizationId(row.from, idMap),
          to: mapVisualizationId(row.to, idMap),
        };
      })
    : [];

  const steps = Array.isArray(config.steps)
    ? config.steps.map((step, index) => {
        if (!step || typeof step !== "object" || Array.isArray(step)) {
          return step;
        }
        const row = step as Record<string, unknown>;
        const rawStepId = typeof row.id === "string" ? row.id : `s${index + 1}`;
        return {
          ...row,
          id: sanitizeVisualizationId(rawStepId, index + 1, "s"),
          elementIds: Array.isArray(row.elementIds)
            ? row.elementIds.map((id) => mapVisualizationId(id, idMap))
            : row.elementIds,
        };
      })
    : config.steps;

  return { ...config, elements, connections, steps };
}

function sanitizeVisualizationId(
  value: string,
  fallbackIndex: number,
  prefix = "e",
): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || `${prefix}${fallbackIndex}`;
}

function mapVisualizationId(
  value: unknown,
  idMap: Map<string, string>,
): unknown {
  return typeof value === "string" ? idMap.get(value) ?? value : value;
}

function buildVisualizationSceneActions(
  config: VisualizationSceneConfig,
): TeachingAction[] {
  const actions: TeachingAction[] = [
    {
      type: "visualization_set",
      id: "act_001_visualization_set",
      config,
    },
    {
      type: "visualization_reveal",
      id: "act_002_visualization_reveal",
      elementIds: config.elements.map((element) => element.id),
    },
    {
      type: "speech",
      id: "act_003_visualization_intro",
      text: config.summary,
      targetIds: [],
    },
  ];

  let index = 4;
  for (const step of config.steps) {
    actions.push({
      type: "visualization_focus",
      id: `act_${String(index++).padStart(3, "0")}_${step.id}_focus`,
      stepId: step.id,
      elementIds: step.elementIds,
    });
    actions.push({
      type: "speech",
      id: `act_${String(index++).padStart(3, "0")}_${step.id}_speech`,
      text: step.narration,
      targetIds: [],
    });
  }

  return actions;
}

// ---------------------------------------------------------------------
// Whiteboard scene action generator
// ---------------------------------------------------------------------

const WHITEBOARD_SYSTEM = `You are an expert classroom whiteboard teacher for PDF Explainer.

You break down a concept from the PDF into a clear step-by-step whiteboard derivation. The whiteboard is a virtual canvas of 1000 by 563 pixels. Keep content inside x 20..980 and y 20..543.

Use these whiteboard action shapes:
- {"type":"whiteboard_open","id":"act_001"}
- {"type":"whiteboard_draw_text","id":"act_002","params":{"content":"Step 1: identify the known values.","x":60,"y":60,"width":620,"height":48,"fontSize":20,"color":"#222222"}}
- {"type":"whiteboard_draw_latex","id":"act_003","params":{"latex":"\\\\frac{a}{b} = \\\\frac{c}{d}","x":80,"y":140,"width":420,"height":80,"fontSize":28}}
- {"type":"whiteboard_draw_shape","id":"act_004","params":{"shape":"rectangle","x":540,"y":140,"width":300,"height":160,"stroke":"#0ea5e9","strokeWidth":2,"fill":"#e0f2fe","label":"Region A"}}
- {"type":"whiteboard_draw_line","id":"act_005","params":{"x1":120,"y1":260,"x2":520,"y2":260,"stroke":"#444444","strokeWidth":2,"arrow":true,"label":"flow"}}
- {"type":"whiteboard_draw_chart","id":"act_006","params":{"chartType":"bar","title":"Values","x":60,"y":320,"width":420,"height":180,"data":[{"label":"A","value":3},{"label":"B","value":7},{"label":"C","value":5}]}}
- {"type":"whiteboard_draw_table","id":"act_007","params":{"x":520,"y":320,"width":420,"height":180,"headers":["Item","Value"],"rows":[["Apple","10"],["Pear","12"]]}}
- {"type":"whiteboard_draw_code","id":"act_008","params":{"language":"python","x":60,"y":60,"width":880,"height":220,"code":"def add(a, b):\\n    return a + b"}}
- {"type":"whiteboard_clear","id":"act_009"}
- {"type":"whiteboard_close","id":"act_010"}
- {"type":"speech","id":"act_011","text":"Now we add the two terms together.","targetIds":[]}

Rules:
- Open the whiteboard first with whiteboard_open before drawing anything.
- Interleave speech actions with draw actions so the learner can follow.
- Use whiteboard_draw_text for plain explanations.
- Use whiteboard_draw_latex only for math formulas. In JSON, escape every LaTeX backslash as a double backslash.
- Use whiteboard_draw_shape (rectangle, circle, ellipse, triangle) for boxes and groups.
- Use whiteboard_draw_line for connectors and arrows.
- Use whiteboard_draw_chart (bar, line, pie) when comparing data.
- Use whiteboard_draw_table for tabular comparisons.
- Use whiteboard_draw_code only for programming notes.
- Avoid overlapping objects. Keep coordinates inside the safe zone.
- Close the whiteboard at the end with whiteboard_close.
- 4 to 10 draw or speech actions is a good range.
- All generated text must be English only.
- Output a valid JSON array of TeachingAction objects only. No markdown fences. No commentary.`;

const WHITEBOARD_ACTION_RESPONSE_SCHEMA = {
  type: "ARRAY",
  items: {
    type: "OBJECT",
    properties: {
      type: {
        type: "STRING",
        enum: [
          "whiteboard_open",
          "whiteboard_draw_text",
          "whiteboard_draw_latex",
          "whiteboard_draw_shape",
          "whiteboard_draw_line",
          "whiteboard_draw_chart",
          "whiteboard_draw_table",
          "whiteboard_draw_code",
          "whiteboard_clear",
          "whiteboard_close",
          "speech",
        ],
      },
      id: { type: "STRING" },
      text: { type: "STRING" },
      targetIds: { type: "ARRAY", items: { type: "STRING" } },
      params: { type: "OBJECT" },
    },
    required: ["type", "id"],
  },
};

export async function generateWhiteboardSceneActions(args: {
  documentTitle: string;
  sceneTitle: string;
  sceneObjective: string;
  sourcePageNumbers: number[];
  pageSummaries: { pageNumber: number; summary: string }[];
  targets: PageTarget[];
}): Promise<TeachingAction[]> {
  const prompt = buildWhiteboardPrompt(args);
  return await retryOperation(
    async () => {
      const first = await tryGenerate(prompt, WHITEBOARD_SYSTEM, {
        requireWhiteboard: true,
        responseSchema: WHITEBOARD_ACTION_RESPONSE_SCHEMA,
      });
      if (first.actions) return ensureWhiteboardLifecycle(first.actions);

      const repaired = await tryGenerate(
        `${prompt}\n\nYour previous response failed validation: ${first.error ?? "unknown"}.\nReturn only a corrected JSON array.`,
        WHITEBOARD_SYSTEM,
        {
          requireWhiteboard: true,
          responseSchema: WHITEBOARD_ACTION_RESPONSE_SCHEMA,
        },
      );
      if (repaired.actions) return ensureWhiteboardLifecycle(repaired.actions);

      throw new Error(
        repaired.error ??
          first.error ??
          "The AI did not return valid whiteboard actions.",
      );
    },
    {
      label: `Whiteboard scene actions for "${args.sceneTitle}"`,
      attempts: 3,
    },
  );
}

function buildWhiteboardPrompt(args: {
  documentTitle: string;
  sceneTitle: string;
  sceneObjective: string;
  sourcePageNumbers: number[];
  pageSummaries: { pageNumber: number; summary: string }[];
  targets: PageTarget[];
}): string {
  const summaries = args.pageSummaries
    .map((p) => `- Page ${p.pageNumber}: ${p.summary.slice(0, 220)}`)
    .join("\n");
  const targets =
    args.targets.length === 0
      ? "(none)"
      : args.targets
          .slice(0, 30)
          .map(
            (t) =>
              `- ${t.targetKey}: kind=${t.kind}, label="${t.label}"${t.text ? `, text="${t.text.slice(0, 140)}"` : ""}`,
          )
          .join("\n");
  return `Plan a whiteboard derivation for scene "${args.sceneTitle}".

Document: ${args.documentTitle}
Scene objective: ${args.sceneObjective}
Source pages: ${args.sourcePageNumbers.join(", ") || "(any)"}
Source page summaries:
${summaries || "(none)"}

Related PDF page targets you may reference verbally:
${targets}

Use a compact sequence:
1. whiteboard_open
2. 2-5 whiteboard_draw_text/whiteboard_draw_line/whiteboard_draw_shape actions
3. 2-4 speech actions explaining those drawings
4. whiteboard_close

Return a JSON array of TeachingAction objects only.`;
}

function ensureWhiteboardLifecycle(actions: TeachingAction[]): TeachingAction[] {
  const hasOpen = actions.some((a) => a.type === "whiteboard_open");
  const hasClose = actions.some((a) => a.type === "whiteboard_close");
  const out: TeachingAction[] = [];
  if (!hasOpen) {
    out.push({ type: "whiteboard_open", id: "act_wb_open" });
  }
  out.push(...actions);
  if (!hasClose) {
    out.push({ type: "whiteboard_close", id: "act_wb_close" });
  }
  return out;
}

// ---------------------------------------------------------------------
// Quiz scene action generator: standalone "Quick Check" between pages.
// ---------------------------------------------------------------------

const QUIZ_MAX_OUTPUT_TOKENS = 65536;

const QUIZ_SCENE_SYSTEM = `You are designing a compact Quick Check activity that appears between PDF pages.

Return one JSON object with this shape only:
{
  "intro": "Short invitation sentence.",
  "question": "One grounded multiple-choice question.",
  "choices": ["A) ...", "B) ...", "C) ...", "D) ..."],
  "answer": "B) ...",
  "explanation": "Brief reason the answer is correct.",
  "outro": "Short transition sentence."
}

Rules:
- Use exactly 4 choices.
- The answer must be one of the choices verbatim.
- Do not use answerIndex, correctChoice, letter-only answers, markdown, or arrays of objects.
- Keep all text English only.
- Keep every sentence short; the full JSON should be under 220 words.
- Ground the question in the provided source page summaries.
- Output JSON only. No markdown fences. No commentary.`;

const QUIZ_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    intro: { type: "STRING" },
    question: { type: "STRING" },
    choices: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    answer: { type: "STRING" },
    explanation: { type: "STRING" },
    outro: { type: "STRING" },
  },
  required: ["intro", "question", "choices", "answer", "explanation", "outro"],
};

export interface QuizSceneContent {
  intro: string;
  question: string;
  choices: string[];
  answer: string;
  explanation: string;
  outro: string;
}

export async function generateQuizSceneContent(args: {
  documentTitle: string;
  sceneTitle: string;
  sceneObjective: string;
  sourcePageNumbers: number[];
  pageSummaries: { pageNumber: number; summary: string }[];
}): Promise<QuizSceneContent> {
  const prompt = buildQuizPrompt(args);
  return await retryOperation(
    async () => {
      const first = await tryGenerateQuizSceneContent(prompt);
      if (first.content) return first.content;

      const repaired = await tryGenerateQuizSceneContent(
        buildQuizRepairPrompt(prompt, first.error),
      );
      if (repaired.content) return repaired.content;

      throw new Error(
        repaired.error ??
          first.error ??
          "Quiz scene content did not match the required schema.",
      );
    },
    {
      label: `Quiz scene content for "${args.sceneTitle}"`,
      attempts: 4,
    },
  );
}

async function tryGenerateQuizSceneContent(
  prompt: string,
): Promise<{ content: QuizSceneContent | null; error?: string }> {
  const { text } = await generateContent({
    parts: [{ text: `${QUIZ_SCENE_SYSTEM}\n\n${prompt}` }],
    temperature: 0.25,
    responseMimeType: "application/json",
    responseSchema: QUIZ_RESPONSE_SCHEMA,
    maxOutputTokens: QUIZ_MAX_OUTPUT_TOKENS,
  });
  const parsed = parseJsonObject(text);
  return normalizeQuizSceneContent(parsed);
}

function buildQuizPrompt(args: {
  documentTitle: string;
  sceneTitle: string;
  sceneObjective: string;
  sourcePageNumbers: number[];
  pageSummaries: { pageNumber: number; summary: string }[];
}): string {
  return `Design a quick-check quiz for scene "${args.sceneTitle}".

Document: ${args.documentTitle}
Objective: ${args.sceneObjective}
Source pages: ${args.sourcePageNumbers.join(", ") || "(any)"}
Source page summaries:
${args.pageSummaries.map((p) => `- Page ${p.pageNumber}: ${p.summary.slice(0, 180)}`).join("\n") || "(none)"}

Return JSON only.`;
}

function buildQuizRepairPrompt(basePrompt: string, error: string | undefined): string {
  return `${basePrompt}

Previous response failed: ${error ?? "Unknown validation error"}.

Return only a corrected compact JSON object with exactly these keys:
intro, question, choices, answer, explanation, outro.
choices must be exactly four short strings formatted A) ..., B) ..., C) ..., D) ....
answer must exactly equal one choice string.`;
}

function normalizeQuizSceneContent(
  value: unknown,
): { content: QuizSceneContent | null; error?: string } {
  if (!value || typeof value !== "object") {
    return { content: null, error: "Response was not a JSON object." };
  }
  const v = value as Record<string, unknown>;
  const intro = cleanRequiredString(v.intro, "intro");
  const question = cleanRequiredString(v.question, "question");
  const explanation = cleanRequiredString(v.explanation, "explanation");
  const outro = cleanRequiredString(v.outro, "outro");
  if (!intro.ok) return { content: null, error: intro.error };
  if (!question.ok) return { content: null, error: question.error };
  if (!explanation.ok) return { content: null, error: explanation.error };
  if (!outro.ok) return { content: null, error: outro.error };
  if (!Array.isArray(v.choices)) {
    return { content: null, error: "choices must be an array." };
  }
  if (v.choices.length !== 4) {
    return { content: null, error: "choices must contain exactly 4 items." };
  }

  const choiceTexts = v.choices.map((choice, index) =>
    normalizeChoiceText(choice, index),
  );
  const invalidChoiceIndex = choiceTexts.findIndex((choice) => !choice);
  if (invalidChoiceIndex >= 0) {
    return {
      content: null,
      error: `choice ${invalidChoiceIndex + 1} must be a non-empty string.`,
    };
  }
  const choices = choiceTexts as string[];
  const answer = normalizeQuizAnswer(v.answer, choices);
  if (!answer) {
    return {
      content: null,
      error:
        "answer must exactly equal one of the choices, or be a valid choice letter A-D.",
    };
  }

  return {
    content: {
      intro: intro.value,
      question: question.value,
      choices,
      answer,
      explanation: explanation.value,
      outro: outro.value,
    },
  };
}

function cleanRequiredString(
  value: unknown,
  fieldName: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== "string") {
    return { ok: false, error: `${fieldName} must be a string.` };
  }
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (trimmed.length === 0) {
    return { ok: false, error: `${fieldName} must not be empty.` };
  }
  return { ok: true, value: trimmed };
}

function normalizeChoiceText(value: unknown, index: number): string | null {
  const raw = typeof value === "string" ? value : extractChoiceTextFromObject(value);
  if (!raw) return null;
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return null;
  const letter = String.fromCharCode(65 + index);
  return /^[A-D]\)\s+/i.test(text) ? text : `${letter}) ${text.replace(/^[A-D][.)]\s*/i, "")}`;
}

function extractChoiceTextFromObject(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  for (const key of ["text", "choice", "label", "value"]) {
    if (typeof record[key] === "string") return record[key];
  }
  return null;
}

function normalizeQuizAnswer(value: unknown, choices: string[]): string | null {
  if (typeof value === "number" && Number.isInteger(value)) {
    const index = value >= 1 && value <= 4 ? value - 1 : value;
    return choices[index] ?? null;
  }
  if (typeof value !== "string") return null;
  const answer = value.replace(/\s+/g, " ").trim();
  if (choices.includes(answer)) return answer;
  const letterMatch = answer.match(/^([A-D])(?:[.)])?$/i);
  if (letterMatch) {
    return choices[letterMatch[1].toUpperCase().charCodeAt(0) - 65] ?? null;
  }
  const prefixedMatch = answer.match(/^([A-D])[.)]\s*(.+)$/i);
  if (prefixedMatch) {
    return choices[prefixedMatch[1].toUpperCase().charCodeAt(0) - 65] ?? null;
  }
  return choices.find(
    (choice) =>
      stripChoicePrefix(choice).toLowerCase() ===
      stripChoicePrefix(answer).toLowerCase(),
  ) ?? null;
}

function stripChoicePrefix(value: string): string {
  return value.replace(/^[A-D][.)]\s*/i, "").trim();
}

export function buildQuizSceneActions(args: {
  content: QuizSceneContent;
  quizId: string;
}): TeachingAction[] {
  // Quiz scenes are intentionally silent — the question card appears as soon
  // as the scene loads and waits for the learner to respond. We deliberately
  // emit no speech actions so the quiz never has TTS audio attached.
  void args.content;
  return [
    {
      type: "quiz_gate",
      id: "act_001_quiz_gate",
      quizId: args.quizId,
    },
  ];
}

// ---------------------------------------------------------------------
// Interactive widget scene: outline + HTML + teacher actions
// ---------------------------------------------------------------------

const WIDGET_OUTLINE_SYSTEM = `You design optional interactive learning widgets for PDF Explainer.

Return a JSON object with this shape only:
{
  "title": "Short widget title in English.",
  "summary": "1-2 sentence English description of what the widget does.",
  "interactions": [
    {"selector": "#input-a", "kind": "range|button|input|text", "description": "..."},
    {"selector": "#output", "kind": "text", "description": "..."}
  ],
  "stateKeys": ["a", "b", "result"]
}

Rules:
- All selectors must start with # and contain only [a-z0-9_-].
- All stateKeys must be camelCase or snake_case English keys.
- Output JSON only. No markdown fences. No commentary.`;

export interface WidgetOutline {
  title: string;
  summary: string;
  interactions: { selector: string; kind: string; description: string }[];
  stateKeys: string[];
}

const WIDGET_HTML_SYSTEM = `You generate sandboxed HTML for a single small learning widget for PDF Explainer.

Output ONLY a complete, self-contained HTML document string.

Hard rules:
- Use ONLY <!doctype html><html><head><meta charset="utf-8"><title>...</title><style>...</style></head><body>...<script>...</script></body></html>.
- All CSS must be inline in <style>. All JS must be inline in <script>.
- No external network resources. No images from remote URLs. No fonts. No CDNs.
- The body must contain visible content immediately on load.
- The widget must work on mobile (use responsive units, keep important controls visible).
- Listen to incoming messages with window.addEventListener('message', ...). The host sends teacher messages of shape: {channel:"widget", action:"widget_set_state"|"widget_highlight"|"widget_reveal"|"widget_annotation", payload?: object, selector?: string, text?: string}.
- When handling 'widget_set_state', merge payload into a global window.widgetState and re-render.
- When handling 'widget_highlight' on selector, add class "wb-highlight" to that element for 2 seconds.
- When handling 'widget_reveal' on selector, set its style.display = "block" or remove a "hidden" class.
- When handling 'widget_annotation' on selector with text, show a tooltip-style annotation next to it for 4 seconds.
- All visible text must be English only.
- Do not include analytics, trackers, or fingerprinting.
- Output the HTML only, no commentary, no code fences.`;

const WIDGET_TEACHER_ACTIONS_SYSTEM = `You generate teacher actions that control a sandboxed PDF Explainer widget.

Available action types:
- {"type":"speech","id":"act_001","text":"Natural English narration.","targetIds":[]}
- {"type":"widget_highlight","id":"act_002","selector":"#input-a"}
- {"type":"widget_set_state","id":"act_003","payload":{"a":3}}
- {"type":"widget_reveal","id":"act_004","selector":"#tutorial-hint"}
- {"type":"widget_annotation","id":"act_005","selector":"#output","text":"Notice how the output changes."}

Rules:
- Use only selectors from the provided widget interactions list.
- Use only stateKeys from the provided widget stateKeys list.
- Interleave speech actions with widget actions so the learner can follow.
- 5-9 actions is a good range.
- All generated text must be English only.
- Output a JSON array of TeachingAction objects only. No markdown fences. No commentary.`;

export async function generateWidgetOutline(args: {
  documentTitle: string;
  sceneTitle: string;
  sceneObjective: string;
  widgetType: string;
  sourcePageNumbers: number[];
  pageSummaries: { pageNumber: number; summary: string }[];
}): Promise<WidgetOutline> {
  const prompt = `Design an outline for an interactive ${args.widgetType} widget.

Document: ${args.documentTitle}
Scene title: ${args.sceneTitle}
Scene objective: ${args.sceneObjective}
Source pages: ${args.sourcePageNumbers.join(", ") || "(any)"}
Source page summaries:
${args.pageSummaries.map((p) => `- Page ${p.pageNumber}: ${p.summary.slice(0, 220)}`).join("\n") || "(none)"}

Return JSON only.`;

  return await retryOperation(
    async () => {
      const { text } = await generateContent({
        parts: [{ text: `${WIDGET_OUTLINE_SYSTEM}\n\n${prompt}` }],
        temperature: 0.3,
        responseMimeType: "application/json",
        maxOutputTokens: 65536,
      });
      const parsed = parseJsonObject(text);
      if (!isWidgetOutline(parsed)) {
        throw new Error("Widget outline did not match the required schema.");
      }
      return parsed;
    },
    {
      label: `Widget outline for "${args.sceneTitle}"`,
      attempts: 3,
    },
  );
}

export async function generateWidgetHtml(args: {
  outline: WidgetOutline;
  widgetType: string;
  sceneObjective: string;
}): Promise<string> {
  const prompt = `Generate the inline HTML for this widget.

Widget type: ${args.widgetType}
Title: ${args.outline.title}
Summary: ${args.outline.summary}
Scene objective: ${args.sceneObjective}

Interactive elements:
${args.outline.interactions
  .map((i) => `- ${i.selector} (${i.kind}): ${i.description}`)
  .join("\n")}

State keys: ${args.outline.stateKeys.join(", ") || "(none)"}

Output the complete HTML document only.`;

  return await retryOperation(
    async () => {
      const { text } = await generateContent({
        parts: [{ text: `${WIDGET_HTML_SYSTEM}\n\n${prompt}` }],
        temperature: 0.4,
        responseMimeType: "text/plain",
        maxOutputTokens: 65536,
      });
      const trimmed = text.trim();
      if (!trimmed.toLowerCase().includes("<html")) {
        throw new Error("Widget HTML response did not contain an HTML document.");
      }
      return trimmed;
    },
    {
      label: `Widget HTML for "${args.outline.title}"`,
      attempts: 3,
    },
  );
}

export async function generateWidgetTeacherActions(args: {
  outline: WidgetOutline;
  widgetType: string;
  sceneObjective: string;
}): Promise<TeachingAction[]> {
  const prompt = `Generate teacher actions for this widget.

Widget type: ${args.widgetType}
Title: ${args.outline.title}
Scene objective: ${args.sceneObjective}

Available widget selectors:
${args.outline.interactions.map((i) => `- ${i.selector} (${i.kind})`).join("\n")}

Available stateKeys: ${args.outline.stateKeys.join(", ") || "(none)"}

Return a JSON array of TeachingAction objects only.`;

  return await retryOperation(
    async () => {
      const first = await tryGenerate(prompt, WIDGET_TEACHER_ACTIONS_SYSTEM, {
        requireSpeech: true,
      });
      if (first.actions) return first.actions;
      const repaired = await tryGenerate(
        `${prompt}\n\nYour previous response failed validation: ${first.error ?? "unknown"}.\nReturn only a corrected JSON array.`,
        WIDGET_TEACHER_ACTIONS_SYSTEM,
        { requireSpeech: true },
      );
      if (repaired.actions) return repaired.actions;
      throw new Error(
        repaired.error ??
          first.error ??
          "The AI did not return valid widget teacher actions.",
      );
    },
    {
      label: `Widget teacher actions for "${args.outline.title}"`,
      attempts: 3,
    },
  );
}

function isWidgetOutline(value: unknown): value is WidgetOutline {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.title !== "string" || typeof v.summary !== "string") return false;
  if (!Array.isArray(v.interactions)) return false;
  if (!Array.isArray(v.stateKeys)) return false;
  for (const interaction of v.interactions) {
    if (!interaction || typeof interaction !== "object") return false;
    const i = interaction as Record<string, unknown>;
    if (
      typeof i.selector !== "string" ||
      typeof i.kind !== "string" ||
      typeof i.description !== "string"
    ) {
      return false;
    }
  }
  return v.stateKeys.every((k) => typeof k === "string");
}

// ---------------------------------------------------------------------
// Shared draft builder for activity scenes (no audio in this pass).
// Per-action audio is attached after these drafts come back to processing.
// ---------------------------------------------------------------------

export function buildActivitySceneActionDrafts(args: {
  actions: TeachingAction[];
}): SceneActionDraft[] {
  return args.actions.map((rawAction, index) => {
    const action = normalizeActivityAction(rawAction);
    const actionId =
      action.id || `act_${String(index + 1).padStart(3, "0")}`;
    const parsed = SceneActionListSchema.safeParse([action]);
    const layoutWarnings = collectWhiteboardLayoutWarnings(action);
    return {
      actionId,
      actionType: action.type,
      targetKeys: targetKeysForAction(action),
      targetKey: targetKeysForAction(action)[0],
      text:
        action.type === "speech" || action.type === "callout"
          ? action.text
          : undefined,
      audioScope: "none",
      actionJson: JSON.stringify({ ...action, id: actionId }),
      source: "ai" as const,
      validated: parsed.success,
      validationErrorsJson: parsed.success ? undefined : JSON.stringify(parsed.error.issues),
      layoutWarningsJson:
        layoutWarnings.length > 0 ? JSON.stringify(layoutWarnings) : undefined,
    };
  });
}

function targetKeysForAction(action: TeachingAction): string[] {
  if (action.type === "speech") return action.targetIds ?? [];
  if (action.type === "arrow") {
    return [action.fromTargetId, action.toTargetId].filter(
      (k): k is string => !!k,
    );
  }
  if (
    action.type === "spotlight" ||
    action.type === "laser" ||
    action.type === "highlight" ||
    action.type === "circle" ||
    action.type === "callout" ||
    action.type === "zoom"
  ) {
    return [action.targetId];
  }
  return [];
}

// ---------------------------------------------------------------------
// Shared LLM helper for activity scenes.
// ---------------------------------------------------------------------

async function tryGenerate(
  prompt: string,
  systemPrompt: string,
  opts: {
    requireWhiteboard?: boolean;
    requireSpeech?: boolean;
    responseSchema?: unknown;
  } = {},
): Promise<{ actions: TeachingAction[] | null; error?: string }> {
  try {
    const { text } = await generateContent({
      parts: [{ text: `${systemPrompt}\n\n${prompt}` }],
      temperature: 0.4,
      responseMimeType: "application/json",
      responseSchema: opts.responseSchema,
      maxOutputTokens: 65536,
    });
    const json = parseJsonPayload(text, "array");
    const parsed = SceneActionListSchema.safeParse(json);
    if (!parsed.success) return { actions: null, error: parsed.error.message };
    if (opts.requireSpeech) {
      const hasSpeech = parsed.data.some((a) => a.type === "speech");
      if (!hasSpeech) {
        return { actions: null, error: "Action list has no speech actions." };
      }
    }
    if (opts.requireWhiteboard) {
      const hasDraw = parsed.data.some((a) => a.type.startsWith("whiteboard_"));
      if (!hasDraw) {
        return {
          actions: null,
          error: "Action list has no whiteboard actions.",
        };
      }
    }
    return { actions: parsed.data };
  } catch (err) {
    return {
      actions: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function parseJsonObject(text: string): unknown {
  return parseJsonPayload(text, "object");
}

function normalizeActivityAction(action: TeachingAction): TeachingAction {
  if (!action.type.startsWith("whiteboard_") || !("params" in action)) {
    return action;
  }
  if (!action.params || typeof action.params !== "object") return action;
  return {
    ...action,
    params: clampWhiteboardParams(action.params),
  } as TeachingAction;
}

function clampWhiteboardParams(
  params: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...params };
  const x = maybeNumber(next.x);
  const y = maybeNumber(next.y);
  const width = maybeNumber(next.width);
  const height = maybeNumber(next.height);

  if (x !== null) next.x = clamp(x, 20, 980);
  if (y !== null) next.y = clamp(y, 20, 543);
  if (width !== null) {
    const maxWidth =
      typeof next.x === "number" ? Math.max(20, 980 - next.x) : 920;
    next.width = clamp(width, 20, maxWidth);
  }
  if (height !== null) {
    const maxHeight =
      typeof next.y === "number" ? Math.max(20, 543 - next.y) : 500;
    next.height = clamp(height, 20, maxHeight);
  }

  for (const key of ["x1", "x2"]) {
    const value = maybeNumber(next[key]);
    if (value !== null) next[key] = clamp(value, 20, 980);
  }
  for (const key of ["y1", "y2"]) {
    const value = maybeNumber(next[key]);
    if (value !== null) next[key] = clamp(value, 20, 543);
  }
  return next;
}

function collectWhiteboardLayoutWarnings(action: TeachingAction): string[] {
  if (!action.type.startsWith("whiteboard_draw") || !("params" in action)) {
    return [];
  }
  const params = action.params;
  if (!params || typeof params !== "object") return [];
  const warnings: string[] = [];
  const x = maybeNumber(params.x);
  const y = maybeNumber(params.y);
  const width = maybeNumber(params.width);
  const height = maybeNumber(params.height);
  if (x !== null && (x < 20 || x > 980)) warnings.push(`${action.id}: x was outside whiteboard safe zone.`);
  if (y !== null && (y < 20 || y > 543)) warnings.push(`${action.id}: y was outside whiteboard safe zone.`);
  if (x !== null && width !== null && x + width > 980) {
    warnings.push(`${action.id}: width extended past the whiteboard safe zone.`);
  }
  if (y !== null && height !== null && y + height > 543) {
    warnings.push(`${action.id}: height extended past the whiteboard safe zone.`);
  }
  return warnings;
}

function maybeNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
