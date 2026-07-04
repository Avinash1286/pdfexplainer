"use node";

import { LessonPlanSchema } from "./actionSchemas";
import type { PageTarget } from "./aiSchemas";
import { generateContent } from "./vertexClient";
import { parseJsonPayload } from "./jsonRepair";
import { retryOperation } from "./retry";

export interface LessonPlanPageInput {
  pageId: string;
  pageNumber: number;
  pageSummary: string;
  teachingGoal: string;
  difficulty: string;
  targets: PageTarget[];
  hasQuiz: boolean;
}

export interface PlannedLessonScene {
  type:
    | "pdf_page"
    | "visualization"
    | "whiteboard"
    | "quiz"
    | "interactive"
    | "summary";
  pageNumber?: number;
  afterPageNumber?: number;
  title: string;
  objective: string;
  sourcePageNumbers: number[];
  widgetType?: "simulation" | "diagram" | "code" | "game" | "visualization3d";
  contentJson: string;
}

export interface PlannedLesson {
  languageDirective: string;
  scenes: PlannedLessonScene[];
}

const LESSON_PLAN_SYSTEM = `You are an expert instructional planner for PDF Explainer.

The original PDF pages are the visual source of truth. Do not redesign pages or describe generated slides. Plan a lesson scene sequence that keeps every original PDF page and inserts only useful learning activities.

Rules:
- Every original PDF page must appear exactly once as a pdf_page scene.
- For documents with 2+ pages, include at least one non-PDF learning activity.
- Insert quizzes only after dense definitions, formulas, procedures, or section endings.
- Insert visualization scenes only when a concept needs abstraction, flow, comparison, or step-by-step expansion.
- Insert interactive scenes only when manipulation or visualization improves understanding.
- Keep activity count modest. Do not add an activity after every page by default.
- All generated text must be English only. This includes narration, titles, labels, quiz questions, answer choices, explanations, widget text, and UI-facing strings.
- Output valid JSON only.

Return this shape:
{
  "languageDirective": "Teach everything in English using clear, student-friendly explanations.",
  "scenes": [
    {"type":"pdf_page","pageNumber":1,"title":"Page 1: ...","objective":"...","sourcePageNumbers":[1]},
    {"type":"quiz","afterPageNumber":1,"title":"Quick Check","objective":"...","sourcePageNumbers":[1]},
    {"type":"visualization","afterPageNumber":2,"title":"Signal Flow Visualization","objective":"...","sourcePageNumbers":[2]}
  ]
}`;

export async function planDocumentLesson(args: {
  documentTitle: string;
  pageCount: number;
  pages: LessonPlanPageInput[];
}): Promise<PlannedLesson> {
  const prompt = buildLessonPlanPrompt(args);

  return await retryOperation(
    async () => {
      const first = await tryPlan(prompt);
      if (first.plan) return normalizeLessonPlan(first.plan, args);

      const repaired = await tryPlan(
        `${prompt}\n\nYour previous response failed validation:\n${first.error ?? "Unknown error"}\n\nReturn only corrected JSON.`,
      );
      if (repaired.plan) return normalizeLessonPlan(repaired.plan, args);

      throw new Error(
        repaired.error ?? first.error ?? "The AI did not return a valid lesson plan.",
      );
    },
    {
      label: "Whole-document lesson planning",
      attempts: 3,
    },
  );
}

function buildLessonPlanPrompt(args: {
  documentTitle: string;
  pageCount: number;
  pages: LessonPlanPageInput[];
}): string {
  return `Plan the scene graph for this PDF lesson.

Document title: ${args.documentTitle}
Page count: ${args.pageCount}

Page inventory:
${args.pages.map(formatPageInventory).join("\n")}

Planning guidance:
- Keep every PDF page as a scene.
- Insert at most ${activityLimitForPageCount(args.pageCount)} non-PDF activity scenes for this document.
- Include at least one quiz or visualization activity when the document has 2+ pages.
- Prefer a quiz after a page only if the page already has a generated quiz or contains dense target kinds.
- Prefer a visualization scene after diagrams, formulas, procedures, comparisons, or multi-step examples.
- Prefer an interactive scene only when the targets suggest a manipulable concept.
- Return valid JSON only.`;
}

function formatPageInventory(page: LessonPlanPageInput): string {
  const targetKinds = summarizeKinds(page.targets);
  return (
    `- Page ${page.pageNumber}: summary="${page.pageSummary.slice(0, 220)}"; ` +
    `goal="${page.teachingGoal.slice(0, 160)}"; difficulty=${page.difficulty}; ` +
    `hasQuiz=${page.hasQuiz}; targetKinds=${targetKinds}`
  );
}

async function tryPlan(
  prompt: string,
): Promise<{ plan: unknown | null; error?: string }> {
  try {
    const { text } = await generateContent({
      parts: [{ text: `${LESSON_PLAN_SYSTEM}\n\n${prompt}` }],
      temperature: 0.25,
      responseMimeType: "application/json",
      maxOutputTokens: 65536,
    });
    const json = parseJsonPayload(text, "object");
    const parsed = LessonPlanSchema.safeParse(json);
    if (!parsed.success) return { plan: null, error: parsed.error.message };
    return { plan: parsed.data };
  } catch (err) {
    return { plan: null, error: err instanceof Error ? err.message : String(err) };
  }
}

function normalizeLessonPlan(
  rawPlan: unknown,
  args: { pageCount: number; pages: LessonPlanPageInput[] },
): PlannedLesson {
  const parsed = LessonPlanSchema.safeParse(rawPlan);
  if (!parsed.success) {
    throw new Error(`Lesson plan did not match schema: ${parsed.error.message}`);
  }

  const activityByAfterPage = new Map<number, PlannedLessonScene[]>();
  for (const scene of parsed.data.scenes) {
    if (scene.type === "pdf_page") continue;
    const activityType =
      scene.type === "whiteboard" ? "visualization" : scene.type;
    const afterPageNumber =
      scene.afterPageNumber ??
      scene.sourcePageNumbers.at(-1) ??
      Math.min(args.pageCount, 1);
    if (afterPageNumber < 1 || afterPageNumber > args.pageCount) continue;
    if (!activityAllowed(activityType, scene.widgetType)) continue;
    const current = activityByAfterPage.get(afterPageNumber) ?? [];
    current.push({
      type: activityType,
      afterPageNumber,
      title: scene.title,
      objective: scene.objective,
      sourcePageNumbers:
        scene.sourcePageNumbers.length > 0
          ? scene.sourcePageNumbers
          : [afterPageNumber],
      widgetType: scene.widgetType,
      contentJson: JSON.stringify({
        planner: "ai",
        type: activityType,
        afterPageNumber,
        widgetType: scene.widgetType ?? null,
      }),
    });
    activityByAfterPage.set(afterPageNumber, current);
  }

  const scenes: PlannedLessonScene[] = [];
  for (let pageNumber = 1; pageNumber <= args.pageCount; pageNumber++) {
    const page = args.pages.find((item) => item.pageNumber === pageNumber);
    const pdfScene = parsed.data.scenes.find(
      (scene) => scene.type === "pdf_page" && scene.pageNumber === pageNumber,
    );
    scenes.push({
      type: "pdf_page",
      pageNumber,
      title: pdfScene?.title || `Page ${pageNumber}`,
      objective:
        pdfScene?.objective ||
        page?.teachingGoal ||
        "Teach the visible PDF page content.",
      sourcePageNumbers: [pageNumber],
      contentJson: JSON.stringify({
        planner: "ai",
        renderer: "pdf_page",
        pageNumber,
      }),
    });

    const activities = (activityByAfterPage.get(pageNumber) ?? []).slice(0, 1);
    scenes.push(...activities);
  }

  if (args.pageCount >= 2 && !hasTeachingActivity(scenes)) {
    throw new Error(
      "Lesson plan did not include any non-PDF learning activity for a multi-page document.",
    );
  }

  return {
    languageDirective: parsed.data.languageDirective,
    scenes,
  };
}

function activityLimitForPageCount(pageCount: number): number {
  if (pageCount <= 1) return 1;
  return Math.min(4, Math.max(2, Math.ceil(pageCount / 2)));
}

function hasTeachingActivity(scenes: PlannedLessonScene[]): boolean {
  return scenes.some(
    (scene) => scene.type !== "pdf_page" && scene.type !== "summary",
  );
}

function summarizeKinds(targets: PageTarget[]): string {
  const counts = new Map<string, number>();
  for (const target of targets) {
    counts.set(target.kind, (counts.get(target.kind) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([kind, count]) => `${kind}:${count}`)
    .join(", ");
}

function activityAllowed(
  type: PlannedLessonScene["type"],
  widgetType?: PlannedLessonScene["widgetType"],
): boolean {
  if (type === "interactive") return !!widgetType;
  return (
    type === "quiz" ||
    type === "visualization" ||
    type === "whiteboard" ||
    type === "summary"
  );
}
