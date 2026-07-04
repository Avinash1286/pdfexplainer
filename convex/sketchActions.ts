"use node";

import { v } from "convex/values";
import { action, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { generateTeachingSketch } from "./sketchGeneration";
import { isCloudTtsEnabled, synthesizeCloudTts } from "./googleCloudTts";
import { storeAudioBytes } from "./audioStorage";
import { assertGenerationEnabled } from "./demoFlag";
import type {
  PlayableDerivationStep,
  PlayableDiagramStep,
  PlayableSketch,
  TeachingSketch,
} from "./aiSchemas";

// Work out a step-by-step explanation ("on the board") for the student's
// request, grounded in the PDF, with a spoken clip per step so the canvas can
// write each line in sync with the narration. Returned directly (not stored).
export const requestSketch = action({
  args: {
    documentId: v.id("documents"),
    currentPageNumber: v.number(),
    question: v.string(),
  },
  handler: async (ctx, args): Promise<PlayableSketch | null> => {
    assertGenerationEnabled();
    const question = args.question.trim();
    if (!question) return null;

    const context = await ctx.runQuery(internal.chat._buildContext, {
      documentId: args.documentId,
      pageNumber: args.currentPageNumber,
    });
    const doc = await ctx.runQuery(internal.processingInternal._getDocument, {
      documentId: args.documentId,
    });
    if (!doc?.fileStorageId) {
      throw new Error("Document file missing");
    }
    const fileBlob = await ctx.storage.get(doc.fileStorageId);
    if (!fileBlob) {
      throw new Error("Could not read uploaded PDF");
    }
    const pdfBase64 = Buffer.from(await fileBlob.arrayBuffer()).toString("base64");

    const sketch: TeachingSketch = await generateTeachingSketch({
      question,
      documentTitle: context.documentTitle,
      currentPageNumber: args.currentPageNumber,
      pdfBase64,
      pdfMimeType: doc.mimeType || "application/pdf",
      pageContext: context.pages,
    });

    const board = await synthesizeBoardAudio(ctx, sketch.board);
    return { title: sketch.title, board };
  },
});

async function synthesizeBoardAudio(
  ctx: ActionCtx,
  board: TeachingSketch["board"],
): Promise<PlayableSketch["board"]> {
  if (board.kind === "derivation") {
    const steps = await Promise.all(
      board.steps.map(
        async (step): Promise<PlayableDerivationStep> => ({
          ...step,
          ...(await synthesizeStepAudio(ctx, step.say)),
        }),
      ),
    );
    return { kind: "derivation", steps };
  }
  const steps = await Promise.all(
    board.steps.map(
      async (step): Promise<PlayableDiagramStep> => ({
        ...step,
        ...(await synthesizeStepAudio(ctx, step.say)),
      }),
    ),
  );
  return { kind: "diagram", elements: board.elements, steps };
}

// One Chirp clip per step (best-effort; stays silent if TTS is off or fails).
async function synthesizeStepAudio(
  ctx: ActionCtx,
  say: string,
): Promise<{ audioUrl?: string; duration?: number }> {
  if (!isCloudTtsEnabled()) return {};
  try {
    const tts = await synthesizeCloudTts({ text: say });
    const storageId = await storeAudioBytes(ctx, tts.audioBytes, tts.mimeType);
    const audioUrl = await ctx.storage.getUrl(storageId);
    return { audioUrl: audioUrl ?? undefined, duration: tts.durationSeconds };
  } catch {
    return {};
  }
}
