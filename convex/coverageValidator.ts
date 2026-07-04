"use node";

import type { TeachingAction } from "./actionSchemas";
import type { PageTarget } from "./aiSchemas";

// Every key target on a page must be taught by at least one speech or visual
// action. Non-key kinds can be skipped without breaking coverage.
//
// Headings/titles and diagrams are intentionally NOT required: forcing coverage
// of every title made the lesson read them aloud, and forcing every "diagram"
// made it describe decorative / example images (a vision model often labels a
// mascot or example photo as a diagram). A real teacher explains genuine
// technical figures by choice — the prompt guides that — without being forced.
const KEY_TARGET_KINDS: ReadonlySet<PageTarget["kind"]> = new Set([
  "definition",
  "formula",
  "table",
  "example",
  "key_point",
]);

const VISUAL_ACTION_TYPES: ReadonlySet<string> = new Set([
  "spotlight",
  "laser",
  "highlight",
  "circle",
  "arrow",
  "callout",
  "zoom",
]);

export interface CoverageReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  missingKeyTargets: PageTarget[];
  unusedTargetReferences: string[];
  hugeTargetReferences: string[];
}

export function validatePageActionCoverage(args: {
  actions: TeachingAction[];
  targets: PageTarget[];
}): CoverageReport {
  const targetByKey = new Map(args.targets.map((t) => [t.targetKey, t]));
  const referencedTargets = collectReferencedTargets(args.actions);

  const errors: string[] = [];
  const warnings: string[] = [];

  let speechCount = 0;
  let speechWithoutTargets = 0;
  for (const action of args.actions) {
    if (action.type !== "speech") continue;
    speechCount += 1;
    if (!action.targetIds || action.targetIds.length === 0) {
      speechWithoutTargets += 1;
    }
    if (!action.text || action.text.trim().length < 3) {
      errors.push(`Speech action ${action.id} has empty or trivially short text.`);
    }
  }

  if (speechCount === 0) {
    errors.push("Page has no speech actions.");
  } else if (speechWithoutTargets > Math.ceil(speechCount / 2)) {
    warnings.push(
      `${speechWithoutTargets} of ${speechCount} speech actions lack target IDs.`,
    );
  }

  const unusedTargetReferences: string[] = [];
  for (const action of args.actions) {
    if (action.type === "speech" || action.type === "quiz_gate") continue;
    if (action.type === "arrow") {
      if (!targetByKey.has(action.toTargetId)) {
        unusedTargetReferences.push(action.toTargetId);
      }
      if (action.fromTargetId && !targetByKey.has(action.fromTargetId)) {
        unusedTargetReferences.push(action.fromTargetId);
      }
      continue;
    }
    if (VISUAL_ACTION_TYPES.has(action.type)) {
      const target = (action as { targetId?: string }).targetId;
      if (target && !targetByKey.has(target)) {
        unusedTargetReferences.push(target);
      }
    }
  }

  const keyTargets = args.targets.filter((t) => KEY_TARGET_KINDS.has(t.kind));
  const missingKeyTargets = keyTargets.filter(
    (t) => !referencedTargets.has(t.targetKey),
  );

  const hugeTargetReferences: string[] = [];
  for (const targetKey of referencedTargets) {
    const target = targetByKey.get(targetKey);
    if (!target) continue;
    if (target.width * target.height > 0.7) {
      hugeTargetReferences.push(targetKey);
    }
  }
  if (hugeTargetReferences.length > 0) {
    warnings.push(
      `Targets cover more than 70% of the page: ${hugeTargetReferences.join(", ")}`,
    );
  }

  if (missingKeyTargets.length > 0) {
    errors.push(
      `Missing teaching for ${missingKeyTargets.length} key target(s): ` +
        missingKeyTargets.map((t) => `${t.targetKey} (${t.kind})`).join(", "),
    );
  }

  if (unusedTargetReferences.length > 0) {
    errors.push(
      `Actions reference ${unusedTargetReferences.length} unknown target id(s): ` +
        Array.from(new Set(unusedTargetReferences)).join(", "),
    );
  }

  const speechOrderIndices = args.actions
    .filter(
      (action): action is Extract<TeachingAction, { type: "speech" }> =>
        action.type === "speech",
    )
    .flatMap((action) => action.targetIds ?? [])
    .map((id) => targetByKey.get(id)?.order ?? -1)
    .filter((idx) => idx >= 0);

  if (speechOrderIndices.length >= 3) {
    let decreases = 0;
    for (let index = 1; index < speechOrderIndices.length; index += 1) {
      if (speechOrderIndices[index] < speechOrderIndices[index - 1]) {
        decreases += 1;
      }
    }
    if (decreases > speechOrderIndices.length / 2) {
      warnings.push("Narration appears to jump backwards across the page often.");
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    missingKeyTargets,
    unusedTargetReferences: Array.from(new Set(unusedTargetReferences)),
    hugeTargetReferences,
  };
}

function collectReferencedTargets(actions: TeachingAction[]): Set<string> {
  const out = new Set<string>();
  for (const action of actions) {
    if (action.type === "speech") {
      for (const id of action.targetIds ?? []) out.add(id);
      continue;
    }
    if (action.type === "arrow") {
      if (action.fromTargetId) out.add(action.fromTargetId);
      out.add(action.toTargetId);
      continue;
    }
    if (VISUAL_ACTION_TYPES.has(action.type)) {
      const id = (action as { targetId?: string }).targetId;
      if (id) out.add(id);
    }
  }
  return out;
}
