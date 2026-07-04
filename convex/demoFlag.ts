// Whether live AI generation is enabled: new lessons, tutor answers,
// simulations, and sketches. When off, the app is explore-only — visitors can
// watch already-generated lessons but no live Gemini/TTS calls run. Mirrors
// NEXT_PUBLIC_DEMO on the client; set with `npx convex env set DEMO on`.
export function isGenerationEnabled(): boolean {
  const flag = (process.env.DEMO ?? "").toLowerCase();
  return flag === "on" || flag === "true" || flag === "1";
}

export function assertGenerationEnabled(): void {
  if (!isGenerationEnabled()) {
    throw new Error(
      "AI is turned off in this demo — explore the already-generated lessons instead.",
    );
  }
}
