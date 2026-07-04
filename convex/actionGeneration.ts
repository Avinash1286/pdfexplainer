"use node";

import {
  SceneActionListSchema,
  validateActionTargets,
  type TeachingAction,
} from "./actionSchemas";
import type {
  DocumentTeachingContext,
  PageAnalysis,
  PageTarget,
  SegmentTiming,
  TimedOverlay,
} from "./aiSchemas";
import type { Id } from "./_generated/dataModel";
import { generateContent } from "./vertexClient";
import { parseJsonPayload } from "./jsonRepair";
import { retryOperation } from "./retry";
import {
  validatePageActionCoverage,
  type CoverageReport,
} from "./coverageValidator";

export type ActionAudioScope = "none" | "page_audio" | "speech_action";

export interface SceneActionDraft {
  actionId: string;
  actionType: TeachingAction["type"];
  targetKey?: string;
  targetKeys?: string[];
  text?: string;
  audioStorageId?: Id<"_storage">;
  audioUrl?: string;
  audioScope?: ActionAudioScope;
  duration?: number;
  start?: number;
  end?: number;
  actionJson: string;
  source: "ai" | "derived_overlay";
  validated: boolean;
  validationErrorsJson?: string;
  layoutWarningsJson?: string;
}

type OverlayTeachingAction = Extract<
  TeachingAction,
  {
    type:
      | "spotlight"
      | "laser"
      | "highlight"
      | "circle"
      | "arrow"
      | "callout"
      | "zoom";
  }
>;

const PAGE_ACTION_SYSTEM = `You are an expert teacher and visual lesson director for PDF Explainer.

The PDF page is fixed as the background. Teach on top of it using the provided page target IDs. These targets are the only valid objects for visual focus actions.

Return a JSON array of TeachingAction objects. Use these shapes:
- {"type":"spotlight","id":"act_001","targetId":"p1_heading_001"}
- {"type":"laser","id":"act_002","targetId":"p1_formula_001"}
- {"type":"circle","id":"act_003","targetId":"p1_formula_001"}
- {"type":"zoom","id":"act_006","targetId":"p1_diagram_001","scale":1.35}
- {"type":"speech","id":"act_007","text":"Natural narration in English.","targetIds":["p1_heading_001"]}

== Narrative arc (every page) ==
Structure each page as Hook → Explain → Example → Insight → Bridge.
- Hook: open with a question, observation, or stakes — never by reading the title verbatim.
- Explain: walk through the actual visible content in reading order.
- Example: tie the concept to a concrete real-world situation OR reuse an example already on the page.
- Insight: state the "so what" — why this matters, what it unlocks, what to remember.
- Bridge: close with a one-sentence handoff toward the next page (skip on the last page).

== Cross-page continuity (CRITICAL) ==
The student is watching one continuous lesson, not a sequence of separate videos. Every page after page 1 must FEEL like the same teacher continuing the conversation, not like a new lecture starting from scratch.
- For pages 2..N, the FIRST speech action MUST connect back to the previous page using a transitional phrase. Use natural, varied connectives — for example: "Building on that…", "Now that we've seen X, let's…", "So with X in mind, here's where it leads…", "Continuing from there…", "That brings us to…", "With that idea, we can now…".
- The first speech action must briefly name the concept the previous page ended on (one phrase is enough — see "previous page summary" below) and then introduce the new page's concept on top of it. Do NOT re-greet the student. Do NOT reintroduce the document or topic.
- The last speech action of every page (except the last page) must contain a forward bridge that hints at what's coming on the next page, so the next page's opener has something to pick up. Examples: "Up next, we'll see how X actually works in practice…", "But how do we measure that? That's what we'll see next."
- On the last page only, replace the bridge with a satisfying close ("Putting it all together…", "And that's the full picture…").
- Page 1 is the only page that may greet or set the stage for the whole document.

== Voice and style ==
- Use contractions and first-person plural: "we", "let's", "notice that…", "you'll see…".
- Ask at least one rhetorical question per page ("Why does this matter?", "What happens if we ignore step two?").
- Vary sentence length: pair short punchy sentences with longer explanatory ones for rhythm.
- Name the concept before defining it: "This is called a measurand — which is just a fancy word for the quantity we want to measure."
- Use simple, student-friendly English. No jargon without an immediate plain-English follow-up.
- Do not greet after page 1.

== Content rule: never restate verbatim ==
Every speech action must add at least one of:
  (a) a concrete real-world example,
  (b) a "why this matters" justification, OR
  (c) an analogy.
Reading the bullet aloud word-for-word is forbidden.

== What to point at (think like a real teacher) ==
A real teacher points only at things the learner must actually look at to follow
the lesson. They do NOT read the slide title aloud while pointing at it, and they
do NOT describe a decorative picture. Be selective — most slides need only 1-3
visual focuses, and some need none.
- Formula or equation → zoom for overview, then circle each key variable, then laser on the equals sign / operator that ties them together, and state the plain-English meaning in your narration.
- Bullet list → spotlight each bullet in turn; when the list as a whole earns it, close by saying "here's why this matters…" in your narration.
- Real technical diagram (circuit schematic, wiring, flowchart, labeled figure the learner must read) → zoom for the whole figure first, then laser to trace the flow step by step, circle at decision nodes or critical junctions.
- Table → spotlight the header row, then laser on the specific values being discussed, and state the pattern or insight in your narration.
- Definition → spotlight the term, then restate it "in plain English…" in your narration.
- Heading or slide title → do NOT spotlight, zoom, or point at it. Just say it naturally as you open, then move on.
- Decorative or symbolic image (mascot, cartoon character, "aha!" face, motivational graphic, stock photo, or an example photo that merely illustrates a concept you've already named) → do NOT point at it, zoom it, or describe what's in it. It exists to make the slide look good. If it illustrates a concept, name the concept in one phrase ("here's a line-follower robot") and keep going — never narrate the picture's contents.
Do not default to "spotlight then laser" for everything.

== Hard rules ==
- Use only target IDs from the provided target list. Point first, then speak.
- Every required coverage target must appear in at least one speech.targetIds entry or one visual targetId/toTargetId.
- Every speech action must have non-empty English text and at least one targetIds entry when possible.
- Do not say "slide"; say "page" only when it sounds natural.
- Do not say "this PDF introduces", "this document introduces", "this page introduces", "the final page", or "as shown in this PDF" unless those exact words are visible content.
- Do not invent content outside the PDF. If extra explanation is necessary, label it as extra explanation.
- Do not target decorative, symbolic, or illustrative images (mascots, cartoon characters, "aha" faces, motivational art, stock/example photos). Never describe the picture's contents. Mention the concept an example image shows in one phrase at most, without a visual action on it.
- Do not point at, spotlight, or zoom slide titles / headings. Say them; don't focus on them.
- You do NOT need to explain everything on the slide. Skip decoration, obvious titles, and filler. Spend visuals only on the content a learner truly needs to look at.
- Do not use huge region targets when a smaller text/heading/formula target is available.
- Avoid quiz_gate and widget actions for PDF page scenes.
- Do not use marker-style highlight actions. Use spotlight for text focus.
- Do not use callout actions. Any short clarification must go into a speech action's narration, never a pinned card on the page.
- Do not use arrow actions. To show a relationship between two targets, point at one with a laser, then move to the other and use a spotlight — narrate the connection in words instead of drawing it.
- Keep the page to 5-9 speech actions unless the page is extremely sparse.
- Output valid JSON only. No markdown fences. No commentary.`;

export async function generatePageTeachingActions(args: {
  documentTitle: string;
  pageNumber: number;
  pageCount: number;
  previousPageSummary: string;
  pageSummary: string;
  teachingGoal: string;
  targets: PageTarget[];
  documentContext?: DocumentTeachingContext;
}): Promise<TeachingAction[]> {
  const validTargetIds = new Set(args.targets.map((target) => target.targetKey));
  const prompt = buildPageActionPrompt(args);

  return await retryOperation(
    async () => {
      const first = await tryGenerateCoveredActions(
        prompt,
        validTargetIds,
        args.targets,
      );
      if (first.actions) return first.actions;

      const repairPrompt =
        `${prompt}\n\nYour previous response failed validation:\n` +
        `${first.error ?? "Unknown validation failure"}\n\n` +
        "Return only a corrected JSON array. Use only valid target IDs. " +
        "If coverage failed, add natural focus/speech actions for every missing target ID.";
      const repaired = await tryGenerateCoveredActions(
        repairPrompt,
        validTargetIds,
        args.targets,
      );
      if (repaired.actions) return repaired.actions;

      throw new Error(
        repaired.error ??
          first.error ??
          "The AI did not return a valid teaching action list.",
      );
    },
    {
      label: `AI teaching actions for page ${args.pageNumber}`,
      attempts: 4,
    },
  );
}

export function actionsToPageAnalysis(args: {
  baseAnalysis: PageAnalysis;
  actions: TeachingAction[];
  targets: PageTarget[];
}): PageAnalysis {
  const targetByKey = new Map(args.targets.map((target) => [target.targetKey, target]));
  const validTargetIds = new Set(targetByKey.keys());
  const referencedTargetIds = new Set<string>();
  const narrationSegments: PageAnalysis["narrationSegments"] = [];
  const overlayPlan: PageAnalysis["overlayPlan"] = [];
  const pendingVisuals: TeachingAction[] = [];
  let lastFocusTarget: string | null = null;

  for (const action of args.actions) {
    if (action.type === "speech") {
      const targetIds = cleanTargetIds(
        action.targetIds && action.targetIds.length > 0
          ? action.targetIds
          : lastFocusTarget
            ? [lastFocusTarget]
            : [],
        validTargetIds,
      );
      for (const targetId of targetIds) referencedTargetIds.add(targetId);
      const segmentId = `seg_${String(narrationSegments.length + 1).padStart(3, "0")}`;
      narrationSegments.push({
        id: segmentId,
        text: action.text.trim(),
        targetRegionIds: targetIds,
      });

      const visuals = pendingVisuals.splice(0);
      if (visuals.length === 0 && targetIds[0]) {
        overlayPlan.push({
          type: "spotlight",
          segmentId,
          targetRegionId: targetIds[0],
          text: null,
          animation: null,
        });
      } else {
        for (const visual of visuals) {
          const item = visualActionToOverlayPlan(visual, segmentId, validTargetIds);
          if (item) {
            overlayPlan.push(item);
            referencedTargetIds.add(item.targetRegionId);
          }
        }
      }
      continue;
    }

    const focusTarget = targetForAction(action);
    if (focusTarget && validTargetIds.has(focusTarget)) {
      lastFocusTarget = focusTarget;
      referencedTargetIds.add(focusTarget);
    }
    if (isOverlayAction(action)) pendingVisuals.push(action);
  }

  if (narrationSegments.length === 0) return args.baseAnalysis;

  const importantRegions = Array.from(referencedTargetIds)
    .map((targetId) => targetByKey.get(targetId))
    .filter((target): target is PageTarget => !!target)
    .map((target) => ({
      regionId: target.targetKey,
      type: importantRegionTypeForTarget(target.kind),
      label: target.label,
      targetBlockIds: [target.targetKey],
      box: {
        x: target.x,
        y: target.y,
        width: target.width,
        height: target.height,
      },
    }));

  return {
    ...args.baseAnalysis,
    importantRegions:
      importantRegions.length > 0 ? importantRegions : args.baseAnalysis.importantRegions,
    narrationSegments,
    overlayPlan,
  };
}

export function buildSceneActionsFromTeachingActions(args: {
  actions: TeachingAction[];
  segmentTimings: SegmentTiming[];
  audioStorageId?: Id<"_storage">;
  audioUrl?: string;
  validTargetKeys: Set<string>;
}): SceneActionDraft[] {
  const timingBySpeechOrder = new Map<number, SegmentTiming>();
  let speechOrder = 0;
  for (const timing of args.segmentTimings) {
    speechOrder += 1;
    timingBySpeechOrder.set(speechOrder, timing);
  }

  let seenSpeech = 0;
  return args.actions.map((action, index) => {
    const targetKeys = targetKeysForAction(action).filter((key) =>
      args.validTargetKeys.has(key),
    );
    const timing = action.type === "speech" ? timingBySpeechOrder.get(++seenSpeech) : null;
    const audioScope =
      action.type === "speech" && args.audioUrl ? "page_audio" : "none";
    const actionJson =
      action.type === "speech"
        ? JSON.stringify({
            ...action,
            audioUrl: args.audioUrl,
            audioStart: timing?.start,
            audioEnd: timing?.end,
            audioScope,
          })
        : JSON.stringify(action);
    const parsed = SceneActionListSchema.safeParse([action]);

    return {
      actionId: action.id || `act_${String(index + 1).padStart(3, "0")}`,
      actionType: action.type,
      targetKey: targetKeys[0],
      targetKeys,
      text: action.type === "speech" || action.type === "callout" ? action.text : undefined,
      audioStorageId: action.type === "speech" ? args.audioStorageId : undefined,
      audioUrl: action.type === "speech" ? args.audioUrl : undefined,
      audioScope,
      duration:
        action.type === "speech" && timing ? Math.max(0, timing.end - timing.start) : undefined,
      start: timing?.start,
      end: timing?.end,
      actionJson,
      source: "ai" as const,
      validated: parsed.success,
      validationErrorsJson: parsed.success ? undefined : JSON.stringify(parsed.error.issues),
    };
  });
}

export function buildDerivedSceneActions(args: {
  analysis: PageAnalysis;
  overlays: TimedOverlay[];
  segmentTimings: SegmentTiming[];
  validTargetKeys: Set<string>;
  audioStorageId?: Id<"_storage">;
  audioUrl?: string;
}): SceneActionDraft[] {
  const timingBySegment = new Map(
    args.segmentTimings.map((timing) => [timing.segmentId, timing]),
  );
  const overlaysBySegment = new Map<string, TimedOverlay[]>();
  for (const overlay of args.overlays) {
    const segment = args.segmentTimings.find(
      (timing) => overlay.start >= timing.start && overlay.end <= timing.end + 0.1,
    );
    if (!segment) continue;
    const list = overlaysBySegment.get(segment.segmentId) ?? [];
    list.push(overlay);
    overlaysBySegment.set(segment.segmentId, list);
  }

  const teachingActions: TeachingAction[] = [];
  const drafts: SceneActionDraft[] = [];
  let order = 0;

  for (const segment of args.analysis.narrationSegments) {
    const timing = timingBySegment.get(segment.id);
    const targetKeys = segment.targetRegionIds
      .flatMap((regionId) => targetKeysForRegion(args.analysis, regionId))
      .filter((targetKey) => args.validTargetKeys.has(targetKey));
    const visualOverlays = overlaysBySegment.get(segment.id) ?? [];
    const visualDrafts = visualOverlays
      .map((overlay) =>
        overlayToActionDraft({
          overlay,
          defaultTargetKey: targetKeys[0],
          order: order + 1,
        }),
      )
      .filter((draft): draft is SceneActionDraft => draft !== null);

    if (visualDrafts.length === 0 && targetKeys[0]) {
      visualDrafts.push(
        makeTargetActionDraft({
          type: "spotlight",
          id: `act_${segment.id}_focus`,
          targetKey: targetKeys[0],
          order: order + 1,
          source: "derived_overlay",
        }),
      );
    }

    for (const draft of visualDrafts) {
      order += 1;
      drafts.push({ ...draft, actionId: draft.actionId || `act_${order}` });
      teachingActions.push(toTeachingAction(drafts.at(-1)!));
    }

    order += 1;
    const duration =
      timing && timing.end > timing.start ? timing.end - timing.start : undefined;
    const speechAction: TeachingAction = {
      type: "speech",
      id: `act_${segment.id}_speech`,
      text: segment.text,
      targetIds: targetKeys,
      audioUrl: args.audioUrl,
      duration,
    };
    const parsed = SceneActionListSchema.safeParse([speechAction]);
    drafts.push({
      actionId: speechAction.id,
      actionType: "speech",
      targetKeys,
      text: segment.text,
      audioStorageId: args.audioStorageId,
      audioUrl: args.audioUrl,
      audioScope: args.audioUrl ? "page_audio" : "none",
      duration,
      start: timing?.start,
      end: timing?.end,
      actionJson: JSON.stringify({
        ...speechAction,
        segmentId: segment.id,
        audioStart: timing?.start,
        audioEnd: timing?.end,
        audioScope: args.audioUrl ? "page_audio" : "none",
      }),
      source: "derived_overlay",
      validated: parsed.success,
      validationErrorsJson: parsed.success ? undefined : JSON.stringify(parsed.error.issues),
    });
    teachingActions.push(speechAction);
  }

  const targetErrors = validateActionTargets(teachingActions, args.validTargetKeys);
  if (targetErrors.length === 0) return drafts;

  return drafts.map((draft) =>
    draft.actionType === "speech"
      ? {
          ...draft,
          targetKeys: draft.targetKeys?.filter((key) => args.validTargetKeys.has(key)),
          validated: false,
          validationErrorsJson: JSON.stringify(targetErrors),
        }
      : draft.targetKey && !args.validTargetKeys.has(draft.targetKey)
        ? {
            ...draft,
            targetKey: undefined,
            validated: false,
            validationErrorsJson: JSON.stringify(targetErrors),
          }
        : {
            ...draft,
            validated: false,
            validationErrorsJson: JSON.stringify(targetErrors),
          },
  );
}

function overlayToActionDraft(args: {
  overlay: TimedOverlay;
  defaultTargetKey?: string;
  order: number;
}): SceneActionDraft | null {
  const targetKey = args.overlay.targetBlockKeys?.[0] ?? args.defaultTargetKey;
  if (!targetKey) return null;

  switch (args.overlay.overlayType) {
    case "spotlight":
    case "highlight":
    case "circle":
    case "zoom":
    case "laser":
      return makeTargetActionDraft({
        type:
          args.overlay.overlayType === "highlight"
            ? "spotlight"
            : args.overlay.overlayType,
        id: `act_${args.overlay.id}`,
        targetKey,
        order: args.order,
        text: args.overlay.text,
        source: "derived_overlay",
      });
    case "pointer":
      return makeTargetActionDraft({
        type: "laser",
        id: `act_${args.overlay.id}`,
        targetKey,
        order: args.order,
        text: args.overlay.text,
        source: "derived_overlay",
      });
    case "dim-background":
      return makeTargetActionDraft({
        type: "spotlight",
        id: `act_${args.overlay.id}`,
        targetKey,
        order: args.order,
        source: "derived_overlay",
      });
    case "callout":
    case "quiz-popup":
      return makeTargetActionDraft({
        type: "callout",
        id: `act_${args.overlay.id}`,
        targetKey,
        order: args.order,
        text: args.overlay.text,
        source: "derived_overlay",
      });
    case "arrow":
      return {
        actionId: `act_${args.overlay.id}`,
        actionType: "arrow",
        targetKey,
        targetKeys: [targetKey],
        start: args.overlay.start,
        end: args.overlay.end,
        audioScope: "none",
        actionJson: JSON.stringify({
          type: "arrow",
          id: `act_${args.overlay.id}`,
          toTargetId: targetKey,
        }),
        source: "derived_overlay",
        validated: true,
      };
  }
}

function makeTargetActionDraft(args: {
  type: "spotlight" | "laser" | "circle" | "callout" | "zoom";
  id: string;
  targetKey: string;
  order: number;
  text?: string;
  source: "derived_overlay";
}): SceneActionDraft {
  const action = {
    type: args.type,
    id: args.id,
    targetId: args.targetKey,
    text: args.text,
  };
  const parsed = SceneActionListSchema.safeParse([action]);
  return {
    actionId: args.id,
    actionType: args.type,
    targetKey: args.targetKey,
    targetKeys: [args.targetKey],
    text: args.text,
    audioScope: "none",
    actionJson: JSON.stringify(action),
    source: args.source,
    validated: parsed.success,
    validationErrorsJson: parsed.success ? undefined : JSON.stringify(parsed.error.issues),
  };
}

function toTeachingAction(draft: SceneActionDraft): TeachingAction {
  const parsed = JSON.parse(draft.actionJson) as TeachingAction;
  return parsed;
}

function targetKeysForRegion(analysis: PageAnalysis, regionId: string): string[] {
  const region = analysis.importantRegions.find((item) => item.regionId === regionId);
  if (!region) return [];
  return region.targetBlockIds.length > 0 ? region.targetBlockIds : [region.regionId];
}

async function tryGenerateCoveredActions(
  prompt: string,
  validTargetIds: Set<string>,
  targets: PageTarget[],
): Promise<{ actions: TeachingAction[] | null; error?: string }> {
  const generated = await tryGenerateActions(prompt, validTargetIds);
  if (!generated.actions) return generated;

  const coverage = validatePageActionCoverage({
    actions: generated.actions,
    targets,
  });
  if (!coverage.ok || coverage.missingKeyTargets.length > 0) {
    return {
      actions: null,
      error: formatCoverageFailure(coverage),
    };
  }

  return generated;
}

async function tryGenerateActions(
  prompt: string,
  validTargetIds: Set<string>,
): Promise<{ actions: TeachingAction[] | null; error?: string }> {
  try {
    const { text } = await generateContent({
      parts: [{ text: `${PAGE_ACTION_SYSTEM}\n\n${prompt}` }],
      temperature: 0.45,
      responseMimeType: "application/json",
      maxOutputTokens: 65536,
    });
    const json = parseJsonPayload(text, "array");
    const parsed = SceneActionListSchema.safeParse(json);
    if (!parsed.success) {
      return { actions: null, error: parsed.error.message };
    }
    // Arrow overlays were retired — they look messy on dense PDF pages and
    // the same idea ("X relates to Y") is better expressed via narration plus
    // a laser/spotlight pair. If the model still emits one, downgrade it to
    // a laser on the destination target so coverage is preserved.
    const filteredActions: TeachingAction[] = parsed.data.map((action) => {
      if (action.type !== "arrow") return action;
      return {
        type: "laser",
        id: action.id,
        targetId: action.toTargetId,
      };
    });
    const targetErrors = validateActionTargets(filteredActions, validTargetIds);
    if (targetErrors.length > 0) {
      return { actions: null, error: targetErrors.join("\n") };
    }
    const speechCount = filteredActions.filter((action) => action.type === "speech").length;
    if (speechCount === 0) {
      return { actions: null, error: "The action list has no speech actions." };
    }
    return { actions: filteredActions };
  } catch (err) {
    return { actions: null, error: err instanceof Error ? err.message : String(err) };
  }
}

function buildPageActionPrompt(args: {
  documentTitle: string;
  pageNumber: number;
  pageCount: number;
  previousPageSummary: string;
  pageSummary: string;
  teachingGoal: string;
  targets: PageTarget[];
  documentContext?: DocumentTeachingContext;
}): string {
  const pageRole = args.documentContext?.pageRoles.find(
    (role) => role.pageNumber === args.pageNumber,
  );
  return `Generate a teaching action script for one fixed PDF page.

Document title: ${args.documentTitle}
Internal page number for sequencing only: ${args.pageNumber} of ${args.pageCount}
This page's position in the lesson: ${args.pageNumber === 1 ? "FIRST PAGE — may greet/set the stage" : args.pageNumber === args.pageCount ? "LAST PAGE — close the lesson, no forward bridge" : "MIDDLE PAGE — must open with a transition from the previous page and end with a bridge to the next"}
Whole-PDF summary: ${args.documentContext?.overallSummary || "(not available)"}
Whole-PDF key concepts: ${args.documentContext?.keyConcepts.slice(0, 8).join("; ") || "(not available)"}
This page's lesson role: ${pageRole?.role || "(infer from the targets and page analysis)"}
Expected visible content on this page: ${pageRole?.keyVisibleContent.slice(0, 8).join("; ") || "(infer from the targets)"}
Current page summary: ${args.pageSummary}
Scene objective: ${args.teachingGoal || "Explain the visible page content clearly."}

== Continuity from previous page ==
${args.pageNumber === 1 ? "(this is the first page — no previous page)" : `Previous page taught: ${args.previousPageSummary || "(no previous summary available — infer from whole-PDF summary)"}\nYour FIRST speech action must reference what was just taught (one short phrase) using a transitional connective like "Building on that…", "Now that we've seen…", "So with that idea, let's…". Do NOT re-greet, do NOT reintroduce the topic.`}

Available page targets:
${formatTargetInventory(args.targets)}

Coverage requirements:
- Required target IDs that must be taught:
${formatRequiredCoverageTargets(args.targets)}
- Every required target ID must appear in at least one speech targetIds array or one visual targetId/toTargetId.
- Explain headings, formulas, tables, diagrams, examples, definitions, and key points in visual order.
- You may intentionally skip low-value paragraph targets, but the page should still feel fully taught.
- Use a natural single-session classroom flow. Greet only if this is page 1.
- Narration must not sound like metadata. Do not mention the file, page count, final page, upload, or "this PDF introduces".
- Prefer tight targets with smaller boxes. If a target box is very large, use it only for a brief overview and then move to smaller targets.
- Do not use marker-style highlight actions. Use spotlight for text focus.
- Do not use arrow actions. Express relationships in narration plus a laser/spotlight pair instead.
- Return only the JSON array of TeachingAction objects.`;
}

function formatTargetInventory(targets: PageTarget[]): string {
  return targets
    .slice(0, 90)
    .map((target) => {
      const text = target.text ? ` text="${target.text.slice(0, 180)}"` : "";
      return `- ${target.targetKey}: kind=${target.kind}, label="${target.label}", box=${fmt(target.x)},${fmt(target.y)},${fmt(target.width)},${fmt(target.height)}${text}`;
    })
    .join("\n");
}

function formatRequiredCoverageTargets(targets: PageTarget[]): string {
  const required = targets
    .filter((target) => isRequiredCoverageTarget(target))
    .slice(0, 60);
  if (required.length === 0) return "- (none)";
  return required
    .map((target) => {
      const text = target.text ? ` text="${target.text.slice(0, 140)}"` : "";
      return `- ${target.targetKey}: ${target.kind}, label="${target.label}"${text}`;
    })
    .join("\n");
}

function isRequiredCoverageTarget(target: PageTarget): boolean {
  // Headings/titles and diagrams are deliberately not "required" — see the note
  // in coverageValidator.ts. This stops the lesson from being forced to point
  // at slide titles and decorative/example images.
  return (
    target.kind === "definition" ||
    target.kind === "formula" ||
    target.kind === "table" ||
    target.kind === "example" ||
    target.kind === "key_point"
  );
}

function formatCoverageFailure(report: CoverageReport): string {
  const missing =
    report.missingKeyTargets.length > 0
      ? report.missingKeyTargets
          .map(
            (target) =>
              `${target.targetKey} (${target.kind}, label="${target.label}")`,
          )
          .join(", ")
      : "none";
  const errors = report.errors.length > 0 ? report.errors.join("\n") : "none";
  return [
    "Coverage validation failed.",
    `Missing required target IDs: ${missing}`,
    `Validation errors: ${errors}`,
    "Regenerate the action list so every missing target ID is included in a natural visual action and a nearby speech action.",
  ].join("\n");
}

function visualActionToOverlayPlan(
  action: TeachingAction,
  segmentId: string,
  validTargetIds: Set<string>,
): PageAnalysis["overlayPlan"][number] | null {
  if (!isOverlayAction(action)) return null;
  const targetRegionId = targetForAction(action);
  if (!targetRegionId || !validTargetIds.has(targetRegionId)) return null;

  if (action.type === "arrow") {
    return {
      type: "arrow",
      segmentId,
      targetRegionId,
      text: null,
      animation: null,
    };
  }

  return {
    type: action.type === "highlight" ? "spotlight" : action.type,
    segmentId,
    targetRegionId,
    text: action.type === "callout" ? action.text : null,
    animation: null,
  };
}

function isOverlayAction(action: TeachingAction): action is OverlayTeachingAction {
  return (
    action.type === "spotlight" ||
    action.type === "laser" ||
    action.type === "highlight" ||
    action.type === "circle" ||
    action.type === "arrow" ||
    action.type === "callout" ||
    action.type === "zoom"
  );
}

function targetForAction(action: TeachingAction): string | null {
  if (action.type === "arrow") return action.toTargetId;
  if (
    action.type === "spotlight" ||
    action.type === "laser" ||
    action.type === "highlight" ||
    action.type === "circle" ||
    action.type === "callout" ||
    action.type === "zoom"
  ) {
    return action.targetId;
  }
  return null;
}

function targetKeysForAction(action: TeachingAction): string[] {
  if (action.type === "speech") return action.targetIds ?? [];
  if (action.type === "arrow") {
    return [action.fromTargetId, action.toTargetId].filter(
      (key): key is string => !!key,
    );
  }
  const target = targetForAction(action);
  return target ? [target] : [];
}

function cleanTargetIds(targetIds: string[], validTargetIds: Set<string>): string[] {
  return Array.from(new Set(targetIds.filter((targetId) => validTargetIds.has(targetId))));
}

function importantRegionTypeForTarget(
  kind: PageTarget["kind"],
): PageAnalysis["importantRegions"][number]["type"] {
  switch (kind) {
    case "heading":
    case "definition":
    case "formula":
    case "diagram":
    case "table":
    case "example":
      return kind;
    case "image":
      return "diagram";
    case "caption":
    case "key_point":
    case "paragraph":
    case "region":
    default:
      return "key_point";
  }
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(3) : "0.000";
}
