"use node";

import { generateContent } from "./vertexClient";

export interface GenerateSimulationArgs {
  title: string;
  details: string;
  documentTitle: string;
  sourcePageNumbers: number[];
  pdfBase64: string;
  pdfMimeType: string;
}

const SYSTEM = `You build a single, self-contained, PLAYABLE interactive simulation
that lets a student FEEL a concept by manipulating it in real time — NOT a static
diagram, a concept map, or a wall of text.

You are given a concept and the source PDF. Choose the most illuminating
interactive mechanic for THIS specific concept and build it. Pick what fits —
do not copy these, they are only examples:
- Vectors / dot & cross product → draggable arrows on a canvas; show the live
  dot product, cross product, and the angle between them as they move.
- Spherical / polar coordinates → sliders for r, theta, phi that move a point in
  a rotatable 3D-looking projection; show the Cartesian (x, y, z) updating live.
- Waves / SHM / oscillation → sliders for amplitude, frequency, phase; animate
  the wave in real time.
- Fields / forces / charges → draggable charges or masses with live field
  arrows / field lines that recompute as they move.
- Functions / graphs → sliders for the parameters that reshape the curve live.
- Geometry / trigonometry → draggable points or handles that update the
  measured lengths/angles live.
- Algorithms / data → step buttons that animate the state changing.

Output ONLY a complete, self-contained HTML document, exactly:
<!doctype html><html><head><meta charset="utf-8"><style>/* all CSS here */</style></head><body>... visuals + controls ...<script>/* all JS here */</script></body></html>

HARD RULES:
- All CSS inline in <style>, all JS inline in <script>. NO external resources:
  no CDNs, no remote scripts/styles, no web fonts, no remote images.
- Use <canvas> or inline <svg> for the visual. Vanilla JavaScript only.
- It MUST be genuinely interactive: at least sliders/buttons/drag that change the
  visual IN REAL TIME as the user interacts. Dragging or moving a slider must
  immediately update both the picture AND the numbers shown.
- Always display the live values and relationships as readable text (current
  angle, result, coordinates, etc.) so the student connects their action to the
  concept.
- Responsive: the visual fills 100% width and resizes with the container (handle
  window 'resize' and size the canvas to its parent). Clean light theme, dark
  text, generous spacing, large/touch-friendly controls.
- Render visible, working content immediately on load. No build step, no console
  errors, no blank screen.
- Put a one-line instruction at the very top telling the user exactly what to
  drag or adjust (e.g. "Drag the blue arrow, or use the sliders").
- English only. No analytics, trackers, or fingerprinting.
- Output the HTML only — no commentary, no explanations, no markdown code fences.`;

export async function generateSimulationHtml(
  args: GenerateSimulationArgs,
): Promise<string> {
  const prompt = buildPrompt(args);
  let html = await tryOnce(args, `${SYSTEM}\n\n${prompt}`);
  if (!isPlausibleHtml(html)) {
    const repair =
      `${SYSTEM}\n\n${prompt}\n\n` +
      "Your previous output was not a complete, self-contained HTML document. " +
      "Return ONLY the full HTML document, starting with <!doctype html>.";
    html = await tryOnce(args, repair);
  }
  if (!isPlausibleHtml(html)) {
    throw new Error("Could not generate a working interactive simulation.");
  }
  return stripFences(html);
}

async function tryOnce(
  args: GenerateSimulationArgs,
  prompt: string,
): Promise<string> {
  const { text } = await generateContent({
    parts: [
      { inlineData: { mimeType: args.pdfMimeType, data: args.pdfBase64 } },
      { text: prompt },
    ],
    temperature: 0.6,
    responseMimeType: "text/plain",
    maxOutputTokens: 65536,
  });
  return text;
}

function buildPrompt(args: GenerateSimulationArgs): string {
  const pages =
    args.sourcePageNumbers.length > 0
      ? `Relevant pages: ${args.sourcePageNumbers.join(", ")}.`
      : "";
  return (
    `Document: ${args.documentTitle}\n` +
    `Concept to simulate: ${args.title}\n` +
    `${args.details ? `What it should convey: ${args.details}\n` : ""}` +
    `${pages}\n\n` +
    "The full PDF is attached for grounding. Build a playable interactive " +
    "simulation that lets the student manipulate this concept and watch it " +
    "respond, so they understand it by doing."
  );
}

function isPlausibleHtml(text: string): boolean {
  const t = stripFences(text).toLowerCase();
  return t.includes("<html") && t.includes("</html>") && t.includes("<script");
}

function stripFences(text: string): string {
  return text
    .replace(/^\s*```(?:html)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
}
