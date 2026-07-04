"use node";

import { z } from "zod";
import { generateContent } from "./vertexClient";
import { parseJsonPayload } from "./jsonRepair";

export interface TutorContextPage {
  pageNumber: number;
  summary: string;
  narration: string;
  teachingGoal?: string;
  targets: {
    targetKey: string;
    kind: string;
    label: string;
    text?: string;
  }[];
}

export interface TutorContext {
  question: string;
  documentTitle: string;
  currentPageNumber: number;
  pdfBase64: string;
  pdfMimeType: string;
  pageContext: TutorContextPage[];
  // When the student clicked a region on the page to ask about it, this is its
  // target key. The tutor centers its answer and first point on that region.
  focusedTargetKey?: string;
}

// One step of the on-PDF pointing walkthrough: spotlight `targetId` while the
// tutor "says" this short chunk. Targets are always on the current page.
export interface TutorPoint {
  targetId: string;
  say: string;
}

export interface TutorResult {
  answer: string;
  sourcePages: number[];
  points: TutorPoint[];
  // Derived from points; kept for back-compat with existing consumers.
  referencedTargetKeys: string[];
}

const TutorAnswerSchema = z.object({
  answerMarkdown: z.string().min(1),
  sources: z.array(z.number()).default([]),
  points: z
    .array(
      z.object({
        targetId: z.string().min(1),
        say: z.string().min(1),
      }),
    )
    .default([]),
});

const MAX_POINTS = 8;

const SYSTEM = `You are a patient, encouraging tutor inside PDF Explainer.
You answer questions about the document the student is reading, and you can
point at regions on the page the student is currently looking at.

You are given the full PDF as the primary source, plus a list of stable PDF
page targets and summaries for every page. A target is a labeled region
(heading, formula, diagram, definition, key point, etc.) with an English label
and sometimes the exact extracted text.

The student may ask about ANY page in the document, not just the page they are
currently looking at. Search the whole document to find the best answer.

== Output format (IMPORTANT) ==
Return ONLY a single JSON object, no markdown fences, with exactly these keys:
{
  "answerMarkdown": "the full answer in GitHub-flavoured Markdown",
  "sources": [<page numbers you used, e.g. 1, 2>],
  "points": [ { "targetId": "<id>", "say": "<short spoken chunk>" }, ... ]
}

Rules for "answerMarkdown":
- GitHub-flavoured Markdown. Use **bold** for key terms, *italic* for emphasis,
  \`inline code\` for identifiers/formulas, bullet/numbered lists for steps,
  level-3 headings ("### Title") only for long answers, fenced code blocks with
  a language hint for code, and KaTeX for math (inline $...$, block $$...$$).
- Markdown tables when comparing things. Do NOT wrap the whole reply in a code fence.
- Do NOT write a "Sources:" line inside answerMarkdown — put page numbers in the
  "sources" array instead.

Rules for "points" (the on-page pointing walkthrough):
- Include points ONLY when the answer involves regions on the CURRENT page (the
  page the student is looking at, named below). The student sees the current
  page, so you can only point there.
- Each point names a "targetId" that MUST be one of the CURRENT PAGE target IDs
  listed below — never invent an ID and never use an ID from another page.
- Order points the way you would actually point while explaining: first thing
  you'd look at first.
- "say" is one short spoken chunk (1-2 sentences) explaining that specific
  region in plain, friendly English.
- If the best answer is on a DIFFERENT page, set "points": [] and, in
  answerMarkdown, tell the student which page to open.
- Use at most ${MAX_POINTS} points. It's fine to return [] when pointing
  wouldn't help (e.g. a general or conceptual question).

Strict content rules:
1) Use ONLY the content provided (PDF + page targets + summaries + narration).
   Do NOT invent facts.
2) If the answer truly is not anywhere in the document, say so honestly.
3) Keep answers friendly and student-friendly. Simple language. English only.
4) If the student asks for an example, give a short one inspired by the document.
5) Do not lecture about unrelated topics.`;

export async function askTutor(ctx: TutorContext): Promise<TutorResult> {
  const currentPageTargetIds = new Set(
    ctx.pageContext
      .filter((page) => page.pageNumber === ctx.currentPageNumber)
      .flatMap((page) => page.targets.map((target) => target.targetKey)),
  );

  const userPrompt = buildUserPrompt(ctx);

  // Generate once; if the JSON doesn't validate, repair once with the error;
  // if that still fails, fall back to treating the raw text as the answer.
  let parsed = await generateAndParse(ctx, `${SYSTEM}\n\n${userPrompt}`);
  if (!parsed.value) {
    const repairPrompt =
      `${SYSTEM}\n\n${userPrompt}\n\n` +
      `Your previous response was not valid JSON in the required shape ` +
      `(${parsed.error ?? "unknown error"}). Return ONLY the corrected JSON object.`;
    parsed = await generateAndParse(ctx, repairPrompt);
  }

  const answerMarkdown =
    parsed.value?.answerMarkdown.trim() ||
    fallbackAnswerFromRaw(parsed.raw) ||
    "Sorry — I couldn't put together an answer for that.";

  // Keep only points that reference a real target on the current page.
  const points: TutorPoint[] = (parsed.value?.points ?? [])
    .filter((point) => currentPageTargetIds.has(point.targetId))
    .slice(0, MAX_POINTS)
    .map((point) => ({ targetId: point.targetId, say: point.say.trim() }));

  // Sources from the structured field, with a couple of fallbacks.
  const sourcePages = new Set<number>(
    (parsed.value?.sources ?? []).filter((n) => Number.isFinite(n)),
  );
  const sourcesLine = (parsed.raw ?? "").match(/Sources?:\s*([^\n]+)/i);
  if (sourcesLine) {
    for (const m of sourcesLine[1].matchAll(/p?\s*(\d+)/gi)) {
      sourcePages.add(Number(m[1]));
    }
  }
  if (points.length > 0) sourcePages.add(ctx.currentPageNumber);
  if (sourcePages.size === 0) sourcePages.add(ctx.currentPageNumber);

  return {
    answer: answerMarkdown,
    sourcePages: Array.from(sourcePages).sort((a, b) => a - b),
    points,
    referencedTargetKeys: points.map((point) => point.targetId),
  };
}

async function generateAndParse(
  ctx: TutorContext,
  prompt: string,
): Promise<{
  value: z.infer<typeof TutorAnswerSchema> | null;
  raw: string;
  error?: string;
}> {
  try {
    const { text } = await generateContent({
      parts: [
        { inlineData: { mimeType: ctx.pdfMimeType, data: ctx.pdfBase64 } },
        { text: prompt },
      ],
      temperature: 0.35,
      responseMimeType: "application/json",
      maxOutputTokens: 65536,
    });
    const json = parseJsonPayload(text, "object");
    const result = TutorAnswerSchema.safeParse(json);
    if (!result.success) {
      return { value: null, raw: text, error: result.error.message };
    }
    return { value: result.data, raw: text };
  } catch (err) {
    return {
      value: null,
      raw: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function buildUserPrompt(ctx: TutorContext): string {
  // The structured per-page block is auxiliary metadata that gives the model
  // citation anchors. The PDF itself carries the actual content, so we trim
  // each page's narration aggressively to keep token usage flat across long
  // documents (we still keep summary/teaching goal in full for top hits).
  const pageContextText = ctx.pageContext
    .map((page, idx) => {
      // The first ~6 pages (current page + nearest neighbours after the
      // current-first reorder) get full narration; the rest get only summaries.
      const includeNarration = idx < 6;
      const narrationText = includeNarration
        ? page.narration
        : truncate(page.narration, 240);
      const targets =
        page.targets.length === 0
          ? ""
          : "Key regions on this page:\n" +
            page.targets
              .slice(0, 8)
              .map(
                (t) =>
                  `  - ${t.targetKey} [${t.kind}] "${t.label}"` +
                  (t.text ? `: ${truncate(t.text, 160)}` : ""),
              )
              .join("\n") +
            "\n";
      return (
        `--- Page ${page.pageNumber} ---\n` +
        (page.summary ? `Summary: ${truncate(page.summary, 320)}\n` : "") +
        (page.teachingGoal ? `Teaching goal: ${truncate(page.teachingGoal, 200)}\n` : "") +
        (narrationText ? `Narration: ${narrationText}\n` : "") +
        targets
      );
    })
    .join("\n");

  const currentPageTargetIds = ctx.pageContext
    .filter((page) => page.pageNumber === ctx.currentPageNumber)
    .flatMap((page) => page.targets.map((target) => target.targetKey));
  const currentPageLine =
    currentPageTargetIds.length > 0
      ? `CURRENT PAGE target IDs you may point at (page ${ctx.currentPageNumber}): ${currentPageTargetIds.join(", ")}`
      : `The current page (page ${ctx.currentPageNumber}) has no pointable targets — return "points": [].`;

  // If the student clicked a region to ask about it, point the tutor straight
  // at that region.
  const focusedTarget = ctx.focusedTargetKey
    ? ctx.pageContext
        .flatMap((page) => page.targets)
        .find((target) => target.targetKey === ctx.focusedTargetKey)
    : undefined;
  const focusLine = focusedTarget
    ? `The student clicked a specific region to ask about it: ${focusedTarget.targetKey} [${focusedTarget.kind}] "${focusedTarget.label}"` +
      (focusedTarget.text ? `: ${truncate(focusedTarget.text, 200)}` : "") +
      `. Center your answer on THIS region and make it your FIRST point.\n\n`
    : "";

  return (
    `Document title: ${ctx.documentTitle}\n` +
    `Student is currently looking at page ${ctx.currentPageNumber}.\n` +
    `${currentPageLine}\n\n` +
    focusLine +
    "The full PDF is attached. The structured page summaries and target labels\n" +
    "below cover EVERY page — answer using whichever pages are most relevant,\n" +
    "but only point at CURRENT PAGE target IDs.\n\n" +
    `${pageContextText}\n\n` +
    `Student question: ${ctx.question}`
  );
}

function fallbackAnswerFromRaw(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  // If the model returned prose instead of JSON, surface it directly rather
  // than failing the whole turn.
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "";
  return trimmed;
}

function truncate(value: string, maxLength: number): string {
  if (!value) return "";
  if (value.length <= maxLength) return value;
  return value.slice(0, Math.max(0, maxLength - 1)).trimEnd() + "…";
}
