"use node";

import { v } from "convex/values";
import { action, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { askTutor } from "./aiTutor";
import { isCloudTtsEnabled, synthesizeCloudTts } from "./googleCloudTts";
import { storeAudioBytes } from "./audioStorage";
import { assertGenerationEnabled } from "./demoFlag";

type TutorPoint = { targetId: string; say: string };
// `audioStorageId` is kept so the clip can be freed when the document is
// deleted; it's stripped before the points reach the client.
type SpokenPoint = TutorPoint & {
  audioUrl?: string;
  duration?: number;
  audioStorageId?: string;
};

// User sends a question. Store the user msg, query the LLM, synthesize a spoken
// clip per pointing step, then store the answer.
export const sendMessage = action({
  args: {
    sessionId: v.id("chatSessions"),
    documentId: v.id("documents"),
    currentPageNumber: v.number(),
    question: v.string(),
    // Set when the student clicked a page region to ask about it.
    focusedTargetKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertGenerationEnabled();
    const text = args.question.trim();
    if (!text) return;

    await ctx.runMutation(internal.chat._insertMessage, {
      sessionId: args.sessionId,
      documentId: args.documentId,
      role: "user",
      content: text,
    });

    const context = await ctx.runQuery(internal.chat._buildContext, {
      documentId: args.documentId,
      pageNumber: args.currentPageNumber,
    });
    const doc = await ctx.runQuery(internal.processingInternal._getDocument, {
      documentId: args.documentId,
    });

    let answer: string;
    let sources: number[] = [];
    let referencedTargetKeys: string[] = [];
    let points: TutorPoint[] = [];
    try {
      if (!doc?.fileStorageId) {
        throw new Error("Document file missing");
      }
      const fileBlob = await ctx.storage.get(doc.fileStorageId);
      if (!fileBlob) {
        throw new Error("Could not read uploaded PDF");
      }
      const pdfBase64 = Buffer.from(await fileBlob.arrayBuffer()).toString(
        "base64",
      );
      const result = await askTutor({
        question: text,
        documentTitle: context.documentTitle,
        currentPageNumber: args.currentPageNumber,
        pdfBase64,
        pdfMimeType: doc.mimeType || "application/pdf",
        pageContext: context.pages,
        focusedTargetKey: args.focusedTargetKey,
      });
      answer = result.answer;
      sources = result.sourcePages;
      referencedTargetKeys = result.referencedTargetKeys;
      points = result.points;
    } catch (err) {
      answer =
        "Sorry -- I couldn't answer that right now. " +
        (err instanceof Error ? err.message : "Unknown error");
    }

    // Give each pointing step its own spoken clip so the on-PDF walkthrough can
    // play in the learner's voice, beat by beat (same per-action model as the
    // lesson). Best-effort: a clip that fails to synthesize just stays text.
    const spokenPoints = await synthesizePointAudio(ctx, points);

    await ctx.runMutation(internal.chat._insertMessage, {
      sessionId: args.sessionId,
      documentId: args.documentId,
      role: "assistant",
      content: answer,
      sourcePages: sources,
      referencedTargetKeys,
      pointingSequenceJson:
        spokenPoints.length > 0 ? JSON.stringify(spokenPoints) : undefined,
    });
  },
});

async function synthesizePointAudio(
  ctx: ActionCtx,
  points: TutorPoint[],
): Promise<SpokenPoint[]> {
  if (points.length === 0 || !isCloudTtsEnabled()) {
    return points.map((point) => ({ targetId: point.targetId, say: point.say }));
  }
  // Synthesize all clips in parallel so the spoken answer is ready about as
  // fast as a single clip rather than the sum of them.
  return await Promise.all(
    points.map(async (point): Promise<SpokenPoint> => {
      try {
        const tts = await synthesizeCloudTts({ text: point.say });
        const storageId = await storeAudioBytes(ctx, tts.audioBytes, tts.mimeType);
        const audioUrl = await ctx.storage.getUrl(storageId);
        return {
          targetId: point.targetId,
          say: point.say,
          audioUrl: audioUrl ?? undefined,
          duration: tts.durationSeconds,
          audioStorageId: storageId,
        };
      } catch {
        return { targetId: point.targetId, say: point.say };
      }
    }),
  );
}
