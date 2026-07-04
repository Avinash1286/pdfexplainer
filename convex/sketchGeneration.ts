"use node";

import { generateContent } from "./vertexClient";
import { parseJsonPayload } from "./jsonRepair";
import { TeachingSketchSchema, type TeachingSketch } from "./aiSchemas";

export interface SketchContextPage {
  pageNumber: number;
  summary: string;
  targets: { targetKey: string; kind: string; label: string; text?: string }[];
}

export interface GenerateSketchArgs {
  question: string;
  documentTitle: string;
  currentPageNumber: number;
  pdfBase64: string;
  pdfMimeType: string;
  pageContext: SketchContextPage[];
}

const SYSTEM = `You are an expert teacher who explains ideas by working them out on
a board, step by step — deriving an equation line by line, OR drawing a diagram
piece by piece — while talking the student through each step.

You are given the student's request and the source PDF. Choose the board that
fits the concept and return a short, well-paced explanation.

Pick ONE board kind:
- "derivation" — for math: working out / deriving an equation line by line.
- "diagram" — for concepts, processes, structures, or relationships: drawing
  labeled boxes and connecting them with arrows (e.g. a flow, a cause→effect, a
  hierarchy, how parts relate).

Return ONLY a JSON object. Use EXACTLY one of these two shapes:

DERIVATION:
{
  "title": "What you're working out",
  "board": {
    "kind": "derivation",
    "steps": [
      { "text": "optional short label", "latex": "optional KaTeX", "say": "what you say while writing this line" }
    ]
  }
}

DIAGRAM:
{
  "title": "What you're drawing",
  "board": {
    "kind": "diagram",
    "elements": [
      { "kind": "node", "id": "n1", "x": 150, "y": 120, "width": 220, "height": 90, "label": "Short label", "shape": "rect" },
      { "kind": "arrow", "id": "a1", "x1": 370, "y1": 165, "x2": 520, "y2": 165, "label": "optional" },
      { "kind": "text", "id": "t1", "x": 120, "y": 60, "content": "A floating note", "emphasis": true },
      { "kind": "latex", "id": "e1", "x": 600, "y": 300, "tex": "v = \\\\frac{d}{t}" },
      { "kind": "line", "id": "l1", "x1": 100, "y1": 400, "x2": 900, "y2": 400 }
    ],
    "steps": [
      { "say": "what you say as these appear", "revealIds": ["n1"] },
      { "say": "next thing you say", "revealIds": ["a1", "n2"] }
    ]
  }
}

Rules (both):
- 3 to 8 steps. Each "say" is one or two short sentences.
- Build it up logically; each step follows from the previous one.
- "latex"/"tex" is KaTeX math only (e.g. "F = ma", "\\\\frac{a}{b}"). In JSON every
  backslash is DOUBLED ("\\\\frac", "\\\\sqrt"). No $ signs. Math only — never prose.
- Plain words go in "text"/"say"/"label"/"content", never in latex.

Diagram layout rules:
- The canvas is 1000 wide by 600 tall. Use most of it; keep a ~40px margin.
- Space nodes out so boxes and labels do NOT overlap. A node is ~200x90.
- Lay flows left→right or top→down. Point each arrow from the edge of one node
  to the edge of the next (use coordinates near the node borders, not centers).
- Keep node labels short (1-4 words). Every element needs a unique "id".
- Each step's "revealIds" lists the element ids that appear during that step, in
  drawing order, so the diagram builds up as you talk. Every element id should be
  revealed by exactly one step.

- Ground it in the PDF when relevant. English only.
- Output VALID JSON only. No markdown fences. No commentary.`;

export async function generateTeachingSketch(
  args: GenerateSketchArgs,
): Promise<TeachingSketch> {
  const prompt = buildPrompt(args);
  let result = await tryOnce(args, `${SYSTEM}\n\n${prompt}`);
  if (!result.sketch) {
    const repairPrompt =
      `${SYSTEM}\n\n${prompt}\n\n` +
      `Your previous response was not valid JSON in the required shape ` +
      `(${result.error ?? "unknown error"}). Return ONLY the corrected JSON object.`;
    result = await tryOnce(args, repairPrompt);
  }
  if (!result.sketch) {
    throw new Error(result.error ?? "Could not work out a step-by-step explanation.");
  }
  return result.sketch;
}

async function tryOnce(
  args: GenerateSketchArgs,
  prompt: string,
): Promise<{ sketch: TeachingSketch | null; error?: string }> {
  try {
    const { text } = await generateContent({
      parts: [
        { inlineData: { mimeType: args.pdfMimeType, data: args.pdfBase64 } },
        { text: prompt },
      ],
      temperature: 0.3,
      responseMimeType: "application/json",
      maxOutputTokens: 65536,
    });
    const json = parseJsonPayload(text, "object");
    const parsed = TeachingSketchSchema.safeParse(json);
    if (!parsed.success) {
      return { sketch: null, error: parsed.error.message };
    }
    return { sketch: parsed.data };
  } catch (err) {
    return {
      sketch: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function buildPrompt(args: GenerateSketchArgs): string {
  const pageContextText = args.pageContext
    .slice(0, 8)
    .map((page) => {
      const items = page.targets
        .slice(0, 6)
        .map(
          (target) =>
            `${target.label}${target.text ? `: ${target.text.slice(0, 120)}` : ""}`,
        )
        .join("; ");
      return (
        `--- Page ${page.pageNumber} ---\n` +
        (page.summary ? `Summary: ${page.summary.slice(0, 240)}\n` : "") +
        (items ? `Key items: ${items}\n` : "")
      );
    })
    .join("\n");

  return (
    `Document title: ${args.documentTitle}\n` +
    `Student is on page ${args.currentPageNumber}.\n\n` +
    "The full PDF is attached. Relevant context:\n" +
    `${pageContextText}\n\n` +
    `Student request: ${args.question}\n\n` +
    "Work this out on the board, step by step."
  );
}
