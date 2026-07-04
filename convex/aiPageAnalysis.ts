"use node";

import { generateContent } from "./vertexClient";
import {
  DocumentTeachingContextSchema,
  PageAnalysisSchema,
  type DocumentTeachingContext,
  type PageAnalysis,
} from "./aiSchemas";
import { PDFDocument } from "pdf-lib";
import type { ExtractedTextBlock } from "./pdfExtract";
import { parseJsonPayload } from "./jsonRepair";
import { retryOperation } from "./retry";

const SYSTEM_PROMPT = `You are an expert teacher, instructional designer, and visual lesson director.

You create interactive explanations on top of the original PDF page.
You MUST NOT redesign the PDF, replace the PDF, or create a new slide.
The PDF page is the fixed visual background.
Your job is to decide HOW TO TEACH this page using narration and overlays.

Rules:
1. Explain only the visible content from the PDF page.
2. If you add extra clarification, label it as "extra explanation".
3. Use simple student-friendly language.
4. Create a logical teaching order using a focus-then-speak rhythm.
5. Use overlays only where they help attention.
6. Report every region's bounding box as "box_2d": [ymin, xmin, ymax, xmax] — integers from 0 to 1000 normalized to the page (your native detection format). Detect the actual pixels of the item; be precise and tight.
7. Use the exact regionId values you create when referring to them in narrationSegments/overlayPlan.
8. Use the same segmentId values you create across narrationSegments and overlayPlan.
9. Be specific: mention actual visible headings, labels, diagrams, formulas, examples, or table content.
10. The attached PDF contains exactly ONE page. Never describe another page.
11. All generated text must be English only. This includes narration, labels, quiz questions, choices, and explanations.
12. Teach like a normal classroom teacher who is engaging the student, not like a file-summary robot.
13. Do not say phrases like "this PDF introduces", "this document introduces", "this page introduces", "the final page", or "in this PDF" unless those words are visibly printed on the page.
14. Start from the visible title or first concept, then explain the actual bullets/formulas/diagram step by step.
15. Output VALID JSON only. No markdown fences. No commentary.

Region geometry rules:
- box_2d is [ymin, xmin, ymax, xmax], integers 0-1000 relative to the page (top-left is [0, 0], bottom-right is [1000, 1000]).
- When a region covers a bullet point or list item, the bounding box MUST span ALL visual lines of that item, including hanging-indent continuations. A wrapped 3-line bullet is ONE region with a tall box, never three separate one-line regions.
- Region boxes must be tight to the actual content but never cut off the tail of a wrapped bullet, formula, caption, or paragraph.
- Split between regions only at the boundary between distinct items (next bullet, next paragraph, next formula, next table row group, etc.), never mid-item.

Cross-page continuity rules:
- The student is watching ONE continuous lesson, not a sequence of separate videos. Pages 2..N must FEEL like the same teacher continuing the same conversation.
- For pages 2..N the FIRST narrationSegment MUST open with a transitional connective such as "Building on that…", "Now that we've seen X, let's…", "So with that idea, here's where it leads…", "Continuing from there…". Use the previous-page context to pick what to reference. Do NOT re-greet, do NOT reintroduce the topic.
- The LAST narrationSegment of any non-final page should end with a one-line forward bridge that hints at the next page.
- Page 1 is the only page that may greet or set the stage for the whole document.

Narration tone rules (apply to every narrationSegments[].text):
- Use first-person plural ("we", "let's") and contractions to feel conversational.
- Ask at least one rhetorical question across the page ("Why does this matter?", "Notice anything?").
- Add either a concrete real-world example, a "why this matters" justification, or a short analogy. Never read the bullet aloud verbatim.
- Name the concept before defining it: "This is called X — which simply means…".
- Vary sentence length intentionally: 15-35 words per segment, mixing short punchy sentences with longer explanatory ones. Short for impact, longer for unpacking.

Overlay rules:
- Do NOT use arrow overlays. To express a relationship between two regions, sequence a laser on one and a spotlight (or callout) on the other and explain the connection in the narration.`;

export interface AnalyzePageArgs {
  documentTitle: string;
  pageNumber: number;
  pageCount: number;
  previousPageSummary?: string;
  documentContext?: DocumentTeachingContext;
  pdfBase64: string;
  pdfMimeType: string;
  textBlocks?: ExtractedTextBlock[];
}

export interface AnalyzeDocumentContextArgs {
  documentTitle: string;
  pageCount: number;
  pdfBase64: string;
  pdfMimeType: string;
  pages: Array<{
    pageNumber: number;
    blocks: ExtractedTextBlock[];
  }>;
}

const DOCUMENT_CONTEXT_SYSTEM = `You are an expert teacher planning a whole-PDF lesson.

Inspect the full PDF and the extracted text inventory. Build a compact teaching context that will help a page-by-page narrator teach like a real classroom teacher.

Rules:
- Describe the actual visible concepts, not file metadata.
- Identify each page's role in the lesson sequence.
- Include concrete headings, formulas, diagrams, examples, terms, or procedures when visible.
- Keep the output concise enough to fit inside later page prompts.
- All text must be English.
- Output valid JSON only. No markdown fences. No commentary.`;

export async function analyzeDocumentContext(
  args: AnalyzeDocumentContextArgs,
): Promise<DocumentTeachingContext> {
  const prompt = `Build a whole-document teaching context for this PDF.

Document title: ${args.documentTitle}
Page count: ${args.pageCount}

Extracted text inventory:
${formatDocumentTextInventory(args.pages)}

Return JSON with this exact shape:
{
  "overallSummary": string,
  "teachingStrategy": string,
  "keyConcepts": string[],
  "languageDirective": string,
  "pageRoles": [
    {
      "pageNumber": number,
      "title": string,
      "role": string,
      "keyVisibleContent": string[],
      "dependsOnPages": number[]
    }
  ]
}`;

  return await retryOperation(
    async () => {
      const { text } = await generateContent({
        parts: [
          {
            inlineData: {
              mimeType: args.pdfMimeType,
              data: args.pdfBase64,
            },
          },
          { text: `${DOCUMENT_CONTEXT_SYSTEM}\n\n${prompt}` },
        ],
        temperature: 0.25,
        responseMimeType: "application/json",
        maxOutputTokens: 65536,
      });
      const parsed = DocumentTeachingContextSchema.safeParse(
        parseJsonPayload(text, "object"),
      );
      if (!parsed.success) {
        throw new Error(
          `Whole-PDF context did not match schema: ${parsed.error.message}`,
        );
      }
      return normalizeDocumentContext(parsed.data, args);
    },
    {
      label: "Whole-PDF context generation",
      attempts: 3,
      shouldRetry: (err) => !isConfigurationError(err),
    },
  );
}

export async function analyzePage(
  args: AnalyzePageArgs,
): Promise<PageAnalysis> {
  const userPrompt = buildUserPrompt(args);

  const parts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [
    {
      inlineData: {
        mimeType: args.pdfMimeType,
        data: args.pdfBase64,
      },
    },
    { text: `${SYSTEM_PROMPT}\n\n${userPrompt}` },
  ];

  // First try — strict JSON
  return await retryOperation(
    async () => {
      try {
        return await generatePageAnalysisOnce(parts);
      } catch (firstError) {
        const repairParts = [
          {
            inlineData: {
              mimeType: args.pdfMimeType,
              data: args.pdfBase64,
            },
          },
          {
            text:
              "Your previous response was not valid JSON for the requested schema. " +
              `Validation error: ${firstError instanceof Error ? firstError.message : String(firstError)}\n` +
              "Return ONLY a JSON object that strictly matches the schema. " +
              "Do not include markdown, prose, or explanations.\n\n" +
              SYSTEM_PROMPT +
              "\n\n" +
              userPrompt,
          },
        ];
        return await generatePageAnalysisOnce(repairParts);
      }
    },
    {
      label: `AI page analysis for page ${args.pageNumber}`,
      attempts: 3,
      shouldRetry: (err) => !isConfigurationError(err),
    },
  );
}

async function generatePageAnalysisOnce(
  parts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  >,
): Promise<PageAnalysis> {
  const { text } = await generateContent({
    parts,
    temperature: 0.4,
    responseMimeType: "application/json",
    maxOutputTokens: 65536,
  });
  const json = parseJsonPayload(text, "object");
  if (!json) {
    throw new Error("Model response did not contain a JSON object.");
  }
  const parsed = PageAnalysisSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`Page analysis did not match schema: ${parsed.error.message}`);
  }
  return parsed.data;
}

function buildUserPrompt(args: AnalyzePageArgs): string {
  const textBlockInventory = formatTextBlockInventory(args.textBlocks ?? []);
  const pageRole = args.documentContext?.pageRoles.find(
    (role) => role.pageNumber === args.pageNumber,
  );
  const isFirstPage = args.pageNumber === 1;
  const isLastPage = args.pageNumber === args.pageCount;
  const positionLabel = isFirstPage
    ? "FIRST PAGE — may greet/set the stage; do not write a back-reference at the start"
    : isLastPage
      ? "LAST PAGE — must open with a back-reference and close the lesson; no forward bridge"
      : "MIDDLE PAGE — must open with a back-reference to the previous page and end with a forward bridge to the next";
  return `Analyze the attached one-page PDF and create a teaching plan for page ${args.pageNumber}.

Input:
- document title: ${args.documentTitle}
- page number: ${args.pageNumber} of ${args.pageCount}
- this page's position in the lesson: ${positionLabel}
- previous page summary (use this to write the opening transition): ${args.previousPageSummary ?? "(none)"}
- whole-document context:
${formatDocumentTeachingContext(args.documentContext, args.pageNumber)}
- role of this page in the whole lesson: ${pageRole?.role || "(infer from visible content)"}
- attached file: ONLY this page, extracted from the original PDF. Inspect the visible page directly.
- extracted PDF text targets:
${textBlockInventory}

Return JSON with this exact shape:
{
  "pageSummary": string,
  "teachingGoal": string,
  "difficulty": "beginner" | "intermediate" | "advanced",
  "importantRegions": [
    {
      "regionId": string,
      "type": "heading" | "definition" | "formula" | "diagram" | "table" | "example" | "key_point",
      "label": string,
      "targetBlockIds": string[],
      "box_2d": [ymin, xmin, ymax, xmax]
    }
  ],
  "narrationSegments": [
    { "id": string, "text": string, "targetRegionIds": string[] }
  ],
  "overlayPlan": [
    {
      "type": "spotlight" | "laser" | "pointer" | "circle" | "callout" | "zoom" | "dim-background" | "quiz-popup",
      "segmentId": string,
      "targetRegionId": string,
      "text": string | null,
      "animation": string | null
    }
  ],
  "quiz": {
    "question": string,
    "choices": string[],
    "answer": string,
    "explanation": string
  }
}

Guidelines:
- Use the OpenMAIC teaching rhythm: focus the exact visible item, then speak about it naturally.
- 5-9 narrationSegments per page is a good range.
- Each narrationSegment should be a natural teacher sentence, 15-35 words, with intentional variation — some short for impact, some longer for explanation. Short sentences create emphasis; longer ones unpack.
- Each segment should target one primary region whenever possible.
- Narration must walk through the page in visual order: title/heading, main diagram/table/formula, then examples or takeaways.
- For pages 2..N: the FIRST narrationSegment must reference the previous page using a transitional connective (e.g. "Building on that…", "Now that we've seen…"). Do NOT re-greet, do NOT reintroduce the topic.
- For pages 1..N-1: the LAST narrationSegment must include a one-line forward bridge that hints at the next page so the next page's opener has something to pick up.
- Use rhetorical questions, real-world examples, and analogies. Never read a bullet aloud verbatim — every segment must add example, justification, or analogy on top of the visible text.
- For each segment, add a "spotlight" overlay on the exact region being explained.
- Add "laser" for brief pinpoint emphasis inside diagrams, formulas, chart values, labels, or examples.
- Do not use marker-style highlights. Use "spotlight" when text should be focused.
- Do not use arrow overlays. To express a relationship between two regions, use a laser on one and a spotlight or callout on the other and explain the connection in narration.
- Use "callout" sparingly for extra explanation, not as the default overlay.
- Every region's box_2d is [ymin, xmin, ymax, xmax] as integers 0-1000, relative to this page only. Detect the exact visible extent of the item, as in object detection.
- Region boxes must be tight around the actual visible content. Do not use huge generic boxes.
- For multi-line bullets or wrapped paragraphs, the box MUST cover ALL of the wrapped lines for that item. Never split a single bullet into multiple regions.
- Do not create a region that covers most of the page. Split bullets, formulas, diagrams, and paragraphs into focused regions — but a single bullet (with all its wrap) is itself one focused region.
- Avoid selecting margins, headers, footers, page numbers, or decorative artwork unless they are being taught.
- When a region corresponds to extracted PDF text, include the matching extracted id in targetBlockIds.
- Use only extracted ids from the inventory for targetBlockIds.
- If a visual region has no matching extracted text target, use [] for targetBlockIds.
- Narration should sound like a teacher continuing one ongoing conversation across the whole document. Use contractions, "we"/"let's", at least one rhetorical question, and at least one example or analogy across the page. Do not produce generic narration like "this page introduces part of the document"; describe what is actually on the page and why it matters.`;
}

function formatDocumentTeachingContext(
  context: DocumentTeachingContext | undefined,
  currentPageNumber: number,
): string {
  if (!context) return "(not available)";
  const pageRole = context.pageRoles.find(
    (role) => role.pageNumber === currentPageNumber,
  );
  const concepts = context.keyConcepts.slice(0, 8).join("; ") || "(none)";
  const currentContent =
    pageRole?.keyVisibleContent.slice(0, 6).join("; ") || "(infer from page)";
  return [
    `Overall lesson: ${context.overallSummary || "(none)"}`,
    `Teaching strategy: ${context.teachingStrategy || "(none)"}`,
    `Key concepts across PDF: ${concepts}`,
    `Current page expected content: ${currentContent}`,
  ].join("\n");
}

function formatDocumentTextInventory(
  pages: AnalyzeDocumentContextArgs["pages"],
): string {
  return pages
    .map((page) => {
      const blocks = page.blocks
        .filter((block) => isUsefulTextBlock(block.text))
        .slice(0, 14)
        .map((block) => {
          const text = block.text.replace(/\s+/g, " ").slice(0, 160);
          return `    - ${block.blockKey} (${block.targetKind}): ${text}`;
        })
        .join("\n");
      return `  Page ${page.pageNumber}:\n${blocks || "    - (no extractable text)"}`;
    })
    .join("\n");
}

function normalizeDocumentContext(
  context: DocumentTeachingContext,
  args: AnalyzeDocumentContextArgs,
): DocumentTeachingContext {
  const rolesByPage = new Map(
    context.pageRoles.map((role) => [role.pageNumber, role]),
  );
  const pageRoles = Array.from({ length: args.pageCount }, (_, index) => {
    const pageNumber = index + 1;
    const existing = rolesByPage.get(pageNumber);
    if (existing) return existing;
    const page = args.pages.find((item) => item.pageNumber === pageNumber);
    const visible = page?.blocks
      .filter((block) => isUsefulTextBlock(block.text))
      .slice(0, 5)
      .map((block) => block.text.replace(/\s+/g, " ").slice(0, 140)) ?? [];
    return {
      pageNumber,
      title: visible[0] ?? `Page ${pageNumber}`,
      role: visible.length > 0
        ? "Teach the visible content and connect it to the previous page."
        : "Use visual page analysis to identify the teachable content.",
      keyVisibleContent: visible,
      dependsOnPages: pageNumber > 1 ? [pageNumber - 1] : [],
    };
  });
  return {
    ...context,
    pageRoles,
  };
}

function formatTextBlockInventory(blocks: ExtractedTextBlock[]): string {
  if (blocks.length === 0) return "(none found)";
  return blocks
    .slice(0, 80)
    .map((block) => {
      const text = block.text.replace(/\s+/g, " ").slice(0, 180);
      // Same box_2d convention the model reports regions in, so it reasons in
      // one coordinate system.
      return `  - ${block.blockKey} (${block.targetKind}, box_2d ${fmtBox2d(block)}): ${text}`;
    })
    .join("\n");
}

function fmtBox2d(block: ExtractedTextBlock): string {
  const to1000 = (n: number) =>
    Math.round(Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0)) * 1000);
  const ymin = to1000(block.y);
  const xmin = to1000(block.x);
  const ymax = to1000(block.y + block.height);
  const xmax = to1000(block.x + block.width);
  return `[${ymin}, ${xmin}, ${ymax}, ${xmax}]`;
}

export async function countPdfPages(args: {
  documentTitle: string;
  pdfBase64: string;
  pdfMimeType: string;
}): Promise<number> {
  void args.documentTitle;
  void args.pdfMimeType;
  try {
    const data = Buffer.from(args.pdfBase64, "base64");
    const pdf = await PDFDocument.load(data, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
    const pageCount = pdf.getPageCount();
    if (Number.isInteger(pageCount) && pageCount > 0) return pageCount;
  } catch (err) {
    throw new Error(
      `Could not determine PDF page count locally: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  throw new Error("Could not determine PDF page count locally.");
}

export async function extractSinglePagePdfBase64(args: {
  pdfBase64: string;
  pageNumber: number;
}): Promise<string> {
  const source = await PDFDocument.load(Buffer.from(args.pdfBase64, "base64"), {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const pageIndex = args.pageNumber - 1;
  if (pageIndex < 0 || pageIndex >= source.getPageCount()) {
    throw new Error(`Page ${args.pageNumber} is outside the PDF page range.`);
  }

  const singlePage = await PDFDocument.create();
  const [copiedPage] = await singlePage.copyPages(source, [pageIndex]);
  singlePage.addPage(copiedPage);
  const bytes = await singlePage.save({ useObjectStreams: false });
  return Buffer.from(bytes).toString("base64");
}

function isConfigurationError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.message.includes("No Google service-account credentials found") ||
    err.message.includes("GOOGLE_APPLICATION_CREDENTIALS_JSON") ||
    err.message.includes("GCP_PROJECT_ID") ||
    err.message.includes("Failed to obtain Google access token") ||
    err.message.includes("invalid_grant") ||
    err.message.includes("401") ||
    err.message.includes("403") ||
    err.message.includes("permission") ||
    err.message.includes("PERMISSION_DENIED") ||
    err.message.includes("UNAUTHENTICATED")
  );
}

function isUsefulTextBlock(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 3) return false;
  if (/^\d+$/.test(clean)) return false;
  if (/^page\s+\d+$/i.test(clean)) return false;
  return true;
}
