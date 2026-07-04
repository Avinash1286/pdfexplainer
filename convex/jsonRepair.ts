"use node";

export function parseJsonPayload(
  text: string,
  preferred: "array" | "object" | "any" = "any",
): unknown | null {
  const cleaned = stripFences(text);
  const direct = parseCandidate(cleaned);
  if (direct !== null) return unwrapActions(direct, preferred);

  const preferredFragment =
    preferred === "array"
      ? extractBalanced(cleaned, "[", "]")
      : preferred === "object"
        ? extractBalanced(cleaned, "{", "}")
        : extractBalanced(cleaned, "[", "]") ?? extractBalanced(cleaned, "{", "}");
  if (preferredFragment) {
    const parsed = parseCandidate(preferredFragment);
    if (parsed !== null) return unwrapActions(parsed, preferred);
  }

  const alternateFragment =
    preferred === "array"
      ? extractBalanced(cleaned, "{", "}")
      : preferred === "object"
        ? extractBalanced(cleaned, "[", "]")
        : null;
  if (alternateFragment) {
    const parsed = parseCandidate(alternateFragment);
    if (parsed !== null) return unwrapActions(parsed, preferred);
  }

  return null;
}

function stripFences(text: string): string {
  return text
    .replace(/^\s*```(?:json|javascript|js)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
}

function parseCandidate(candidate: string): unknown | null {
  for (const value of [
    candidate,
    candidate.replace(/,\s*([}\]])/g, "$1"),
    candidate
      .replace(/[“”]/g, "\"")
      .replace(/[‘’]/g, "'")
      .replace(/,\s*([}\]])/g, "$1"),
  ]) {
    try {
      return JSON.parse(value);
    } catch {
      /* keep trying */
    }
  }
  return null;
}

function unwrapActions(value: unknown, preferred: "array" | "object" | "any") {
  if (
    preferred === "array" &&
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Array.isArray((value as { actions?: unknown }).actions)
  ) {
    return (value as { actions: unknown[] }).actions;
  }
  return value;
}

function extractBalanced(
  text: string,
  openToken: "[" | "{",
  closeToken: "]" | "}",
): string | null {
  const start = text.indexOf(openToken);
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }

    if (ch === "\"") {
      inString = true;
      continue;
    }
    if (ch === openToken) depth += 1;
    if (ch === closeToken) depth -= 1;
    if (depth === 0) return text.slice(start, i + 1);
  }
  return null;
}
