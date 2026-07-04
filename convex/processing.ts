"use node";

import { v } from "convex/values";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  analyzeDocumentContext,
  analyzePage,
  extractSinglePagePdfBase64,
} from "./aiPageAnalysis";
import {
  extractPageTextTargets,
  readPdfPageSizes,
  type ExtractPageTextResult,
} from "./pdfExtract";
import {
  planDocumentLesson,
  type LessonPlanPageInput,
} from "./lessonPlanner";
import { getGeminiModel, synthesizeSpeech } from "./vertexClient";
import { isCloudTtsEnabled, synthesizeCloudTts } from "./googleCloudTts";
import {
  actionsToPageAnalysis,
  buildSceneActionsFromTeachingActions,
  generatePageTeachingActions,
  type SceneActionDraft,
} from "./actionGeneration";
import {
  attachTargetKeysToAnalysis,
  mergePageTargets,
} from "./pageTargets";
import {
  buildActivitySceneActionDrafts,
  buildQuizSceneActions,
  generateQuizSceneContent,
  generateVisualizationScene,
  generateWidgetHtml,
  generateWidgetOutline,
  generateWidgetTeacherActions,
} from "./activitySceneGeneration";
import { validatePageActionCoverage } from "./coverageValidator";
import type { TeachingAction } from "./actionSchemas";
import {
  PageAnalysisSchema,
  type DocumentTeachingContext,
  type PageTarget,
} from "./aiSchemas";
import { retryOperation, serializeError } from "./retry";
import { storeAudioBytes } from "./audioStorage";


export const startDocumentProcessing = internalAction({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    await ctx.runMutation(internal.processingInternal._startProcessingJob, {
      documentId,
      type: "process_document",
    });
    const doc = await ctx.runQuery(internal.processingInternal._getDocument, {
      documentId,
    });
    if (!doc || !doc.fileStorageId) {
      await ctx.runMutation(internal.processingInternal._setStatus, {
        documentId,
        status: "failed",
        errorMessage: "Document file missing",
        progressPercent: 0,
        processingStage: "Failed",
      });
      return;
    }

    try {
      await ctx.runMutation(internal.processingInternal._setStatus, {
        documentId,
        status: "rendering_pages",
        progressPercent: 5,
        processingStage: "Reading PDF for Gemini...",
      });
      const fileBlob = await ctx.storage.get(doc.fileStorageId);
      if (!fileBlob) throw new Error("Could not read uploaded PDF");
      const pdfBase64 = Buffer.from(await fileBlob.arrayBuffer()).toString(
        "base64",
      );
      const pdfMimeType = doc.mimeType || "application/pdf";
      const pages = await prepareDocumentForPageJobs(ctx, {
        doc,
        pdfBase64,
        pdfMimeType,
      });

      await ctx.runMutation(internal.processingInternal._queuePageJobs, {
        documentId,
        ownerId: doc.ownerId,
        pageNumbers: pages.map((page) => page.pageNumber),
      });
      await ctx.runMutation(internal.processingInternal._finishProcessingJob, {
        documentId,
        type: "process_document",
        status: "completed",
      });
      await ctx.runMutation(internal.processingInternal._setStatus, {
        documentId,
        status: "analyzing_pages",
        progressPercent: 25,
        processingStage: `Scheduled ${pages.length} page job${pages.length === 1 ? "" : "s"}...`,
      });

      if (pages[0]) {
        await ctx.scheduler.runAfter(
          0,
          internal.processing.processDocumentPage,
          { documentId, pageNumber: pages[0].pageNumber },
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("startDocumentProcessing failed:", err);
      await ctx.runMutation(internal.processingInternal._finishProcessingJob, {
        documentId,
        type: "process_document",
        status: "failed",
        errorMessage: message,
      });
      await ctx.runMutation(internal.processingInternal._setStatus, {
        documentId,
        status: "failed",
        progressPercent: 0,
        processingStage: "Failed",
        errorMessage: message,
      });
    }
  },
});

export const processDocumentPage = internalAction({
  args: { documentId: v.id("documents"), pageNumber: v.number() },
  handler: async (ctx, { documentId, pageNumber }) => {
    // If the document was deleted while this job was queued, abandon quietly —
    // before touching any job/status rows that no longer exist.
    const doc = await ctx.runQuery(internal.processingInternal._getDocument, {
      documentId,
    });
    if (!doc) return;
    if (!doc.fileStorageId) {
      await ctx.runMutation(internal.processingInternal._setStatus, {
        documentId,
        status: "failed",
        errorMessage: "Document file missing",
        progressPercent: 0,
        processingStage: "Failed",
      });
      return;
    }
    const job = await ctx.runMutation(
      internal.processingInternal._startProcessingJob,
      { documentId, type: "analyze_page", pageNumber },
    );

    try {
      const pages = await ctx.runQuery(
        internal.processingInternal._listPagesForDocument,
        { documentId },
      );
      const page = pages.find((item) => item.pageNumber === pageNumber);
      if (!page) throw new Error(`Page ${pageNumber} metadata missing.`);

      const pageCount = doc.pageCount ?? pages.length;
      const fileBlob = await ctx.storage.get(doc.fileStorageId);
      if (!fileBlob) throw new Error("Could not read uploaded PDF");
      const pdfBase64 = Buffer.from(await fileBlob.arrayBuffer()).toString(
        "base64",
      );
      const previousSummary =
        pageNumber > 1
          ? await ctx.runQuery(internal.processingInternal._getPageSummary, {
              documentId,
              pageNumber: pageNumber - 1,
            })
          : "";

      await processSinglePdfPageJob(ctx, {
        doc,
        page: {
          pageId: page._id,
          pageNumber: page.pageNumber,
          width: page.width,
          height: page.height,
        },
        pageCount,
        pdfBase64,
        pdfMimeType: doc.mimeType || "application/pdf",
        previousSummary,
        documentContext: parseDocumentContext(doc.documentContextJson),
      });

      await ctx.runMutation(internal.processingInternal._finishProcessingJob, {
        documentId,
        type: "analyze_page",
        pageNumber,
        status: "completed",
      });
      await scheduleNextPageOrFinalize(ctx, { doc, pageNumber, pageCount });
    } catch (err) {
      if (err instanceof DocumentDeletedError) {
        // The document was deleted mid-generation — stop the chain quietly:
        // no retry, no error status, no next page scheduled.
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Page ${pageNumber} job failed:`, err);
      await ctx.runMutation(internal.processingInternal._finishProcessingJob, {
        documentId,
        type: "analyze_page",
        pageNumber,
        status: "failed",
        errorMessage: message,
      });

      if (job.attempt < job.maxAttempts) {
        await ctx.runMutation(internal.processingInternal._setStatus, {
          documentId,
          status: "analyzing_pages",
          progressPercent: progressForPage(pageNumber, doc.pageCount ?? pageNumber),
          processingStage: `Retrying page ${pageNumber} after a transient failure...`,
        });
        await ctx.scheduler.runAfter(
          15_000,
          internal.processing.processDocumentPage,
          { documentId, pageNumber },
        );
        return;
      }

      await ctx.runMutation(internal.processingInternal._setPageError, {
        documentId,
        pageNumber,
        errorMessage: `Page ${pageNumber}: ${message}`,
      });
      await scheduleNextPageOrFinalize(ctx, {
        doc,
        pageNumber,
        pageCount: doc.pageCount ?? pageNumber,
      });
    }
  },
});

export const finalizeDocument = internalAction({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    // Abandon quietly if the document was deleted before finalize ran (also
    // avoids _startProcessingJob throwing on a missing doc).
    const doc = await ctx.runQuery(internal.processingInternal._getDocument, {
      documentId,
    });
    if (!doc) return;
    const job = await ctx.runMutation(
      internal.processingInternal._startProcessingJob,
      { documentId, type: "finalize_document" },
    );

    try {
      await ctx.runMutation(internal.processingInternal._setStatus, {
        documentId,
        status: "generating_overlays",
        progressPercent: 94,
        processingStage: "Planning lesson scenes...",
      });
      const pages = await ctx.runQuery(
        internal.processingInternal._listPagesForDocument,
        { documentId },
      );
      const summaries = await ctx.runQuery(
        internal.processingInternal._listAllPageSummaries,
        { documentId },
      );
      if (summaries.length === 0) {
        const failedDoc = await ctx.runQuery(
          internal.processingInternal._getDocument,
          { documentId },
        );
        await ctx.runMutation(internal.processingInternal._setStatus, {
          documentId,
          status: "failed",
          progressPercent: 0,
          processingStage: "Failed",
          errorMessage: failedDoc?.errorMessage
            ? `${failedDoc.errorMessage}\nNo pages were processed successfully.`
            : "No pages were processed successfully.",
        });
        return;
      }

      const quizPageNumbers = new Set(
        await ctx.runQuery(internal.processingInternal._listQuizPageNumbers, {
          documentId,
        }),
      );
      const targetRows = await ctx.runQuery(
        internal.processingInternal._listTargetsForPages,
        { documentId, pageNumbers: pages.map((page) => page.pageNumber) },
      );
      const targetsByPage = new Map<number, typeof targetRows>();
      for (const target of targetRows) {
        const list = targetsByPage.get(target.pageNumber) ?? [];
        list.push(target);
        targetsByPage.set(target.pageNumber, list);
      }
      const summaryByPage = new Map(
        summaries.map((summary) => [summary.pageNumber, summary]),
      );
      const missingPages = pages
        .filter((page) => !summaryByPage.has(page.pageNumber))
        .map((page) => page.pageNumber);
      if (missingPages.length > 0) {
        throw new Error(
          `Cannot finalize lesson because page analysis failed for page(s): ${missingPages.join(", ")}.`,
        );
      }
      const plannerPages: LessonPlanPageInput[] = pages.map((page) => {
        const summary = summaryByPage.get(page.pageNumber)!;
        return {
          pageId: page._id,
          pageNumber: page.pageNumber,
          pageSummary: summary.summary,
          teachingGoal: summary.teachingGoal,
          difficulty: summary.difficulty,
          targets: (targetsByPage.get(page.pageNumber) ?? []).map((target) => ({
            targetKey: target.targetKey,
            kind: target.kind as never,
            label: target.label,
            text: target.text,
            x: target.x,
            y: target.y,
            width: target.width,
            height: target.height,
            order: target.order,
            source: "pdf_text",
            confidence: 0.8,
          })),
          hasQuiz: quizPageNumbers.has(page.pageNumber),
        };
      });

      // Checkpoint: bail before the lesson-plan AI call if just deleted.
      await ensureDocumentExists(ctx, documentId);
      const lessonPlan = await planDocumentLesson({
        documentTitle: doc.title,
        pageCount: doc.pageCount ?? pages.length,
        pages: plannerPages,
      });
      await ctx.runMutation(internal.processingInternal._applyLessonPlanScenes, {
        documentId,
        scenes: lessonPlan.scenes.map((scene) => ({
          type: scene.type,
          pageNumber: scene.pageNumber,
          afterPageNumber: scene.afterPageNumber,
          title: scene.title,
          objective: scene.objective,
          sourcePageNumbers: scene.sourcePageNumbers,
          widgetType: scene.widgetType,
          contentJson: scene.contentJson,
          languageDirective: lessonPlan.languageDirective,
        })),
      });

      await ctx.runMutation(internal.processingInternal._setStatus, {
        documentId,
        status: "generating_overlays",
        progressPercent: 96,
        processingStage: "Generating activity scenes...",
      });
      // Checkpoint: bail before activity-scene generation (AI + TTS) if deleted.
      await ensureDocumentExists(ctx, documentId);
      await generateActivitySceneActions(ctx, {
        documentId,
        documentTitle: doc.title,
      });

      await ctx.runMutation(internal.processingInternal._finishProcessingJob, {
        documentId,
        type: "finalize_document",
        status: "completed",
      });
      await ctx.runMutation(internal.processingInternal._setStatus, {
        documentId,
        status: "ready",
        progressPercent: 100,
        processingStage: "Lesson ready",
      });
    } catch (err) {
      if (err instanceof DocumentDeletedError) {
        // Deleted mid-finalize — stop quietly, no retry.
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      await ctx.runMutation(internal.processingInternal._finishProcessingJob, {
        documentId,
        type: "finalize_document",
        status: "failed",
        errorMessage: message,
      });
      if (job.attempt < job.maxAttempts) {
        await ctx.scheduler.runAfter(
          15_000,
          internal.processing.finalizeDocument,
          { documentId },
        );
        return;
      }
      console.error("finalizeDocument failed:", err);
      await ctx.runMutation(internal.processingInternal._setStatus, {
        documentId,
        status: "failed",
        progressPercent: 0,
        processingStage: "Failed",
        errorMessage: message,
      });
    }
  },
});

interface PreparedPdfPage {
  pageId: Id<"documentPages">;
  pageNumber: number;
  width: number;
  height: number;
}

async function prepareDocumentForPageJobs(
  ctx: ActionCtx,
  args: {
    doc: Doc<"documents">;
    pdfBase64: string;
    pdfMimeType: string;
  },
): Promise<PreparedPdfPage[]> {
  const { doc, pdfBase64, pdfMimeType } = args;
  const documentId = doc._id;

  await ctx.runMutation(internal.processingInternal._setStatus, {
    documentId,
    status: "analyzing_pages",
    progressPercent: 15,
    processingStage: "Detecting PDF page count...",
  });

  const pageSizes = await readPdfPageSizes({ pdfBase64 });
  const pageCount = pageSizes.length;
  if (pageCount <= 0) throw new Error("Could not determine PDF page count.");
  await ctx.runMutation(internal.processingInternal._setPageCount, {
    documentId,
    pageCount,
  });

  const pageIdByNumber = new Map<number, Id<"documentPages">>();
  const pages = pageSizes.map((size) => ({
    pageNumber: size.pageNumber,
    width: size.width,
    height: size.height,
  }));
  for (const page of pages) {
    const pageId = await ctx.runMutation(internal.processingInternal._upsertPage, {
      documentId,
      pageNumber: page.pageNumber,
      width: page.width,
      height: page.height,
    });
    pageIdByNumber.set(page.pageNumber, pageId);
  }

  await ctx.runMutation(
    internal.processingInternal._replacePdfScenesForDocument,
    {
      documentId,
      pages: pages.map((page) => ({
        pageId: pageIdByNumber.get(page.pageNumber)!,
        pageNumber: page.pageNumber,
      })),
    },
  );

  await ctx.runMutation(internal.processingInternal._setStatus, {
    documentId,
    status: "extracting_text",
    progressPercent: 18,
    processingStage: "Reading PDF text and visual targets...",
  });
  const textExtractions = new Map<number, ExtractPageTextResult>();
  for (const page of pages) {
    const pageId = pageIdByNumber.get(page.pageNumber)!;
    const textExtraction = await safeExtractTextTargets({
      pdfBase64,
      pageNumber: page.pageNumber,
    });
    textExtractions.set(page.pageNumber, textExtraction);
    await ctx.runMutation(internal.processingInternal._replacePageTextBlocks, {
      documentId,
      pageId,
      pageNumber: page.pageNumber,
      blocks: textExtraction.blocks.map((block) => ({
        blockKey: block.blockKey,
        text: block.text,
        x: block.x,
        y: block.y,
        width: block.width,
        height: block.height,
        blockType: block.blockType,
        confidence: block.confidence,
        order: block.order,
      })),
    });
  }

  await ctx.runMutation(internal.processingInternal._setStatus, {
    documentId,
    status: "analyzing_pages",
    progressPercent: 22,
    processingStage: "Building whole-PDF teaching context...",
  });
  const documentContext = await analyzeDocumentContext({
    documentTitle: doc.title,
    pageCount,
    pdfBase64,
    pdfMimeType,
    pages: pages.map((page) => ({
      pageNumber: page.pageNumber,
      blocks: textExtractions.get(page.pageNumber)?.blocks ?? [],
    })),
  });
  await ctx.runMutation(internal.processingInternal._setDocumentContext, {
    documentId,
    documentContextJson: JSON.stringify(documentContext),
  });

  return pages.map((page) => ({
    pageId: pageIdByNumber.get(page.pageNumber)!,
    ...page,
  }));
}

// Thrown by a checkpoint when the document was deleted mid-generation, so the
// page job can abandon the remaining (expensive) AI work instead of finishing
// it and throwing it away.
class DocumentDeletedError extends Error {
  constructor() {
    super("Document was deleted during processing.");
    this.name = "DocumentDeletedError";
  }
}

async function ensureDocumentExists(
  ctx: ActionCtx,
  documentId: Id<"documents">,
): Promise<void> {
  const doc = await ctx.runQuery(internal.processingInternal._getDocument, {
    documentId,
  });
  if (!doc) throw new DocumentDeletedError();
}

async function processSinglePdfPageJob(
  ctx: ActionCtx,
  args: {
    doc: Doc<"documents">;
    page: PreparedPdfPage;
    pageCount: number;
    pdfBase64: string;
    pdfMimeType: string;
    previousSummary: string;
    documentContext?: DocumentTeachingContext;
  },
): Promise<void> {
  const { doc, page, pageCount, pdfBase64, pdfMimeType } = args;
  const documentId = doc._id;
  const baseProgress = progressForPage(page.pageNumber, pageCount);

  await ctx.runMutation(internal.processingInternal._setStatus, {
    documentId,
    status: "analyzing_pages",
    progressPercent: baseProgress,
    processingStage: `Analyzing page ${page.pageNumber} of ${pageCount}...`,
  });

  const pagePdfBase64 = await extractSinglePagePdfBase64({
    pdfBase64,
    pageNumber: page.pageNumber,
  });
  const textExtraction = await safeExtractTextTargets({
    pdfBase64,
    pageNumber: page.pageNumber,
  });
  await ctx.runMutation(internal.processingInternal._replacePageTextBlocks, {
    documentId,
    pageId: page.pageId,
    pageNumber: page.pageNumber,
    blocks: textExtraction.blocks.map((block) => ({
      blockKey: block.blockKey,
      text: block.text,
      x: block.x,
      y: block.y,
      width: block.width,
      height: block.height,
      blockType: block.blockType,
      confidence: block.confidence,
      order: block.order,
    })),
  });

  // Checkpoint: bail before the slow page analysis if the doc was just deleted.
  await ensureDocumentExists(ctx, documentId);
  const analysis = await analyzePage({
    documentTitle: doc.title,
    pageNumber: page.pageNumber,
    pageCount,
    previousPageSummary: args.previousSummary,
    documentContext: args.documentContext,
    pdfBase64: pagePdfBase64,
    pdfMimeType,
    textBlocks: textExtraction.blocks,
  });
  const parsed = PageAnalysisSchema.parse(analysis);
  const targetBuild = mergePageTargets({
    pageNumber: page.pageNumber,
    textTargets: textExtraction.targets,
    regions: parsed.importantRegions,
  });
  const normalizedAnalysis = attachTargetKeysToAnalysis(
    parsed,
    targetBuild.regionTargetKeys,
  );
  // Checkpoint: bail before action generation if the doc was just deleted.
  await ensureDocumentExists(ctx, documentId);
  const generatedActions = await generatePageTeachingActions({
    documentTitle: doc.title,
    pageNumber: page.pageNumber,
    pageCount,
    previousPageSummary: args.previousSummary,
    pageSummary: normalizedAnalysis.pageSummary,
    teachingGoal: normalizedAnalysis.teachingGoal,
    targets: targetBuild.targets,
    documentContext: args.documentContext,
  });

  const initialReport = validatePageActionCoverage({
    actions: generatedActions,
    targets: targetBuild.targets,
  });
  if (!initialReport.ok || initialReport.missingKeyTargets.length > 0) {
    throw new Error(
      `AI action coverage failed for page ${page.pageNumber}: ` +
        `${initialReport.errors.join("; ") || "no hard errors"}; ` +
        `${initialReport.missingKeyTargets.length} key target(s) were not taught.`,
    );
  }

  const teachingAnalysis = actionsToPageAnalysis({
    baseAnalysis: normalizedAnalysis,
    actions: generatedActions,
    targets: targetBuild.targets,
  });
  const narrationText = teachingAnalysis.narrationSegments
    .map((s) => s.text)
    .join(" ");

  await ctx.runMutation(internal.processingInternal._savePageExplanation, {
    documentId,
    pageId: page.pageId,
    pageNumber: page.pageNumber,
    pageSummary: teachingAnalysis.pageSummary,
    teachingGoal: teachingAnalysis.teachingGoal,
    difficulty: teachingAnalysis.difficulty,
    narrationText,
    narrationSegmentsJson: JSON.stringify(teachingAnalysis.narrationSegments),
    importantRegionsJson: JSON.stringify(teachingAnalysis.importantRegions),
    aiModel: getGeminiModel(),
  });
  await ctx.runMutation(internal.processingInternal._replacePageTargets, {
    documentId,
    pageId: page.pageId,
    pageNumber: page.pageNumber,
    targets: targetBuild.targets,
  });

  if (normalizedAnalysis.quiz) {
    await ctx.runMutation(internal.processingInternal._saveQuiz, {
      documentId,
      pageId: page.pageId,
      pageNumber: page.pageNumber,
      question: normalizedAnalysis.quiz.question,
      choicesJson: JSON.stringify(normalizedAnalysis.quiz.choices),
      answer: normalizedAnalysis.quiz.answer,
      explanation: normalizedAnalysis.quiz.explanation,
    });
  }

  await ctx.runMutation(internal.processingInternal._setStatus, {
    documentId,
    status: "generating_audio",
    progressPercent: baseProgress + 3,
    processingStage: `Generating narration for page ${page.pageNumber}...`,
  });
  // Checkpoint: bail before the per-step TTS (many calls) if just deleted.
  await ensureDocumentExists(ctx, documentId);
  await generateAndStorePageSpeech(ctx, {
    documentId,
    pageId: page.pageId,
    pageNumber: page.pageNumber,
    generatedActions,
    targets: targetBuild.targets,
  });
  await ctx.runMutation(internal.processingInternal._markPageReady, {
    pageId: page.pageId,
  });
}

async function scheduleNextPageOrFinalize(
  ctx: ActionCtx,
  args: { doc: Doc<"documents">; pageNumber: number; pageCount: number },
) {
  const nextPageNumber = args.pageNumber + 1;
  if (nextPageNumber <= args.pageCount) {
    await ctx.runMutation(internal.processingInternal._setStatus, {
      documentId: args.doc._id,
      status: "analyzing_pages",
      progressPercent: progressForPage(nextPageNumber, args.pageCount),
      processingStage: `Queued page ${nextPageNumber} of ${args.pageCount}...`,
    });
    await ctx.scheduler.runAfter(0, internal.processing.processDocumentPage, {
      documentId: args.doc._id,
      pageNumber: nextPageNumber,
    });
    return;
  }

  await ctx.runMutation(internal.processingInternal._queueFinalizeJob, {
    documentId: args.doc._id,
    ownerId: args.doc.ownerId,
  });
  await ctx.scheduler.runAfter(0, internal.processing.finalizeDocument, {
    documentId: args.doc._id,
  });
}

function progressForPage(pageNumber: number, pageCount: number): number {
  const total = Math.max(1, pageCount);
  return 25 + Math.floor(((Math.max(1, pageNumber) - 1) / total) * 65);
}

function parseDocumentContext(
  documentContextJson: string | undefined,
): DocumentTeachingContext | undefined {
  if (!documentContextJson) return undefined;
  try {
    return JSON.parse(documentContextJson) as DocumentTeachingContext;
  } catch {
    return undefined;
  }
}

interface SpeechActionTtsResult {
  audioBytes: Uint8Array;
  mimeType: string;
  durationSeconds: number;
  voice: string;
  provider: string;
}

interface StoredSpeechActionAudio {
  draft: SceneActionDraft;
  audioStorageId: Id<"_storage">;
  audioUrl: string;
  duration: number;
  voice: string;
  provider: string;
}

// Per-action narration is the ONLY audio path. Each speech action becomes its
// own clip, so the page has no shared timeline for a highlight to drift
// against: the playback engine draws a beat's visual, plays that beat's clip
// start-to-finish, then advances. Timing on each scene action comes from its
// own clip duration — no SSML marks, no page-level audio file.
async function generateAndStorePageSpeech(
  ctx: ActionCtx,
  args: {
    documentId: Id<"documents">;
    pageId: Id<"documentPages">;
    pageNumber: number;
    generatedActions: TeachingAction[];
    targets: PageTarget[];
  },
): Promise<void> {
  const validTargetKeys = new Set(args.targets.map((target) => target.targetKey));
  const drafts = buildSceneActionsFromTeachingActions({
    actions: args.generatedActions,
    segmentTimings: [],
    validTargetKeys,
  });
  const sceneActions = await attachSpeechActionAudio(ctx, {
    pageNumber: args.pageNumber,
    actions: drafts,
  });
  await ctx.runMutation(
    internal.processingInternal._replaceSceneActionsForPage,
    {
      documentId: args.documentId,
      pageId: args.pageId,
      pageNumber: args.pageNumber,
      actions: sceneActions,
    },
  );
}

async function attachSpeechActionAudio(
  ctx: ActionCtx,
  args: {
    pageNumber: number;
    actions: SceneActionDraft[];
  },
): Promise<SceneActionDraft[]> {
  const speechActions = args.actions.filter(
    (action) => action.actionType === "speech" && action.text?.trim(),
  );
  if (speechActions.length === 0) {
    return args.actions;
  }

  const stored: StoredSpeechActionAudio[] = [];
  try {
    for (const draft of speechActions) {
      const text = draft.text?.trim();
      if (!text) throw new Error(`Speech action ${draft.actionId} has no text.`);

      const tts = await synthesizeSpeechAction({ text });
      const audioStorageId = await storeAudioBytes(
        ctx,
        tts.audioBytes,
        tts.mimeType,
      );
      const audioUrl = await ctx.storage.getUrl(audioStorageId);
      if (!audioUrl) {
        throw new Error(`Could not create URL for action ${draft.actionId}.`);
      }
      stored.push({
        draft,
        audioStorageId,
        audioUrl,
        duration: Math.max(0.25, tts.durationSeconds),
        voice: tts.voice,
        provider: tts.provider,
      });
    }
  } catch (err) {
    await cleanupStoredActionAudio(ctx, stored);
    throw new Error(
      `Per-action TTS failed for page ${args.pageNumber}: ${serializeError(err)}`,
    );
  }

  const audioByActionId = new Map(
    stored.map((item) => [item.draft.actionId, item]),
  );
  let cursor = 0;
  return args.actions.map((draft) => {
    if (draft.actionType !== "speech") return draft;
    const audio = audioByActionId.get(draft.actionId);
    if (!audio) return draft;

    const start = cursor;
    const end = start + audio.duration;
    cursor = end;

    return {
      ...draft,
      audioStorageId: audio.audioStorageId,
      audioUrl: audio.audioUrl,
      audioScope: "speech_action",
      duration: audio.duration,
      start,
      end,
      actionJson: patchSpeechActionJson(draft, {
        audioStorageId: audio.audioStorageId,
        audioUrl: audio.audioUrl,
        duration: audio.duration,
        audioStart: 0,
        audioEnd: audio.duration,
        timelineStart: start,
        timelineEnd: end,
        audioProvider: audio.provider,
        audioVoice: audio.voice,
        audioScope: "speech_action",
      }),
    };
  });
}

async function synthesizeSpeechAction(args: {
  text: string;
}): Promise<SpeechActionTtsResult> {
  if (isCloudTtsEnabled()) {
    return await retryOperation(
      async () => await synthesizeCloudTts({ text: args.text }),
      {
        label: "Google Cloud TTS speech action",
        attempts: 3,
      },
    );
  }

  const gemini = await retryOperation(
    async () => await synthesizeSpeech({ text: args.text }),
    {
      label: "Gemini TTS speech action",
      attempts: 3,
    },
  );
  return {
    audioBytes: gemini.wavBuffer,
    mimeType: "audio/wav",
    durationSeconds: gemini.durationSeconds,
    voice: process.env.GEMINI_TTS_VOICE ?? "Kore",
    provider: "vertex-ai-gemini-tts",
  };
}

async function cleanupStoredActionAudio(
  ctx: ActionCtx,
  stored: StoredSpeechActionAudio[],
) {
  for (const item of stored) {
    try {
      await ctx.storage.delete(item.audioStorageId);
    } catch {
      /* ignore cleanup failures */
    }
  }
}

function patchSpeechActionJson(
  draft: SceneActionDraft,
  patch: {
    audioStorageId: Id<"_storage">;
    audioUrl: string;
    duration: number;
    audioStart: number;
    audioEnd: number;
    timelineStart: number;
    timelineEnd: number;
    audioProvider: string;
    audioVoice: string;
    audioScope: "speech_action";
  },
): string {
  try {
    const parsed = JSON.parse(draft.actionJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return JSON.stringify({ ...parsed, ...patch });
    }
  } catch {
    /* fall through to a minimal speech action JSON */
  }

  return JSON.stringify({
    type: "speech",
    id: draft.actionId,
    text: draft.text ?? "",
    targetIds: draft.targetKeys ?? [],
    ...patch,
  });
}

async function safeExtractTextTargets(args: {
  pdfBase64: string;
  pageNumber: number;
}): Promise<ExtractPageTextResult> {
  return await retryOperation(
    async () => await extractPageTextTargets(args),
    {
      label: `PDF text target extraction for page ${args.pageNumber}`,
      attempts: 3,
    },
  );
}

// ---------------------------------------------------------------------
// Activity scene expansion: turn each non-pdf_page scene from the lesson plan
// into concrete sceneActions (and side-effects: widget rows, quiz rows, etc.).
// Scene failures fail the finalize job so Convex retry/error state is visible.
// ---------------------------------------------------------------------
async function generateActivitySceneActions(
  ctx: ActionCtx,
  args: { documentId: Id<"documents">; documentTitle: string },
): Promise<void> {
  const scenes = await ctx.runQuery(
    internal.processingInternal._listActivityScenes,
    { documentId: args.documentId },
  );
  if (scenes.length === 0) return;

  const allSummaries = await ctx.runQuery(
    internal.processingInternal._listAllPageSummaries,
    { documentId: args.documentId },
  );

  for (const scene of scenes) {
    try {
      const sourcePageNumbers = sceneSourcePageNumbers(scene);
      const pageSummaries = allSummaries
        .filter((s) => sourcePageNumbers.includes(s.pageNumber))
        .map((s) => ({ pageNumber: s.pageNumber, summary: s.summary }));
      const targets = await ctx.runQuery(
        internal.processingInternal._listTargetsForPages,
        { documentId: args.documentId, pageNumbers: sourcePageNumbers },
      );

      let actions: TeachingAction[] | null = null;

      if (scene.type === "visualization" || scene.type === "whiteboard") {
        const visualization = await generateVisualizationScene({
          documentTitle: args.documentTitle,
          sceneTitle: scene.title,
          sceneObjective: scene.objective,
          sourcePageNumbers,
          pageSummaries,
          targets: targets.map((t) => ({
            targetKey: t.targetKey,
            kind: t.kind as never,
            label: t.label,
            text: t.text,
            x: t.x,
            y: t.y,
            width: t.width,
            height: t.height,
            order: t.order,
            source: "ai_region",
            confidence: 0.8,
          })),
        });
        actions = visualization.actions;
      } else if (scene.type === "quiz") {
        const quizContent = await generateQuizSceneContent({
          documentTitle: args.documentTitle,
          sceneTitle: scene.title,
          sceneObjective: scene.objective,
          sourcePageNumbers,
          pageSummaries,
        });

        const quizId = await ctx.runMutation(
          internal.processingInternal._saveSceneQuiz,
          {
            documentId: args.documentId,
            sceneId: scene._id,
            pageNumber: sourcePageNumbers[0],
            question: quizContent.question,
            choicesJson: JSON.stringify(quizContent.choices),
            answer: quizContent.answer,
            explanation: quizContent.explanation,
          },
        );

        actions = buildQuizSceneActions({
          content: quizContent,
          quizId: quizId as unknown as string,
        });
      } else if (scene.type === "interactive") {
        const content = (() => {
          try {
            return JSON.parse(scene.contentJson) as { widgetType?: string };
          } catch {
            return {};
          }
        })();
        const widgetType =
          (content.widgetType as
            | "simulation"
            | "diagram"
            | "code"
            | "game"
            | "visualization3d"
            | undefined) ?? "simulation";

        const outline = await generateWidgetOutline({
          documentTitle: args.documentTitle,
          sceneTitle: scene.title,
          sceneObjective: scene.objective,
          widgetType,
          sourcePageNumbers,
          pageSummaries,
        });
        const html = await generateWidgetHtml({
          outline,
          widgetType,
          sceneObjective: scene.objective,
        });

        await ctx.runMutation(
          internal.processingInternal._saveWidgetForScene,
          {
            documentId: args.documentId,
            sceneId: scene._id,
            widgetType,
            title: outline.title,
            summary: outline.summary,
            html,
            outlineJson: JSON.stringify(outline),
          },
        );

        actions = await generateWidgetTeacherActions({
          outline,
          widgetType,
          sceneObjective: scene.objective,
        });
      } else if (scene.type === "summary") {
        actions = buildSummarySceneActions({
          documentTitle: args.documentTitle,
          sceneTitle: scene.title,
          sceneObjective: scene.objective,
          pageSummaries: allSummaries,
        });
      }

      if (!actions) {
        throw new Error(`No actions generated for activity scene ${scene._id}.`);
      }

      assertActivitySceneHasVisibleWork({
        sceneTitle: scene.title,
        sceneType: scene.type,
        actions,
      });

      let drafts = buildActivitySceneActionDrafts({ actions });
      drafts = await attachActivitySceneAudio(ctx, {
        sceneTitle: scene.title,
        actions: drafts,
      });

      await ctx.runMutation(
        internal.processingInternal._replaceSceneActionsForScene,
        {
          documentId: args.documentId,
          sceneId: scene._id,
          actions: drafts,
        },
      );
    } catch (err) {
      // An activity scene (quiz / widget / visualization / summary) is an
      // optional enrichment inserted between PDF pages. A single one failing
      // must never sink the whole lesson, so we drop just that scene and keep
      // going — the PDF page scenes and the other activities still play.
      console.warn(
        `Activity scene ${scene._id} (${scene.type}) "${scene.title}" failed; dropping it: ${serializeError(err)}`,
      );
      await ctx.runMutation(internal.processingInternal._dropActivityScene, {
        documentId: args.documentId,
        sceneId: scene._id,
      });
    }
  }
}

function assertActivitySceneHasVisibleWork(args: {
  sceneTitle: string;
  sceneType: string;
  actions: TeachingAction[];
}) {
  // Quiz scenes are intentionally silent — the question card is the work, and
  // buildQuizSceneActions deliberately emits no speech so the quiz never gets
  // TTS. They're validated by their quiz gate below, not by narration.
  if (args.sceneType !== "quiz") {
    const hasSpeech = args.actions.some((action) => action.type === "speech");
    if (!hasSpeech) {
      throw new Error(`Activity scene "${args.sceneTitle}" has no narration.`);
    }
  }

  if (args.sceneType === "visualization" || args.sceneType === "whiteboard") {
    const hasConfig = args.actions.some(
      (action) => action.type === "visualization_set",
    );
    const hasFocus = args.actions.some(
      (action) =>
        action.type === "visualization_focus" ||
        action.type === "visualization_reveal",
    );
    if (!hasConfig || !hasFocus) {
      throw new Error(
        `Visualization scene "${args.sceneTitle}" has no visible visualization actions.`,
      );
    }
  }

  if (args.sceneType === "quiz") {
    const hasGate = args.actions.some((action) => action.type === "quiz_gate");
    if (!hasGate) {
      throw new Error(`Quiz scene "${args.sceneTitle}" has no quiz gate.`);
    }
  }
}

function sceneSourcePageNumbers(scene: {
  sourcePageNumbers: number[];
  contentJson: string;
}): number[] {
  if (scene.sourcePageNumbers.length > 0) return scene.sourcePageNumbers;
  try {
    const parsed = JSON.parse(scene.contentJson) as {
      afterPageNumber?: number;
    };
    if (typeof parsed.afterPageNumber === "number") {
      return [parsed.afterPageNumber];
    }
  } catch {
    /* ignore */
  }
  return [];
}

function buildSummarySceneActions(args: {
  documentTitle: string;
  sceneTitle: string;
  sceneObjective: string;
  pageSummaries: { pageNumber: number; summary: string }[];
}): TeachingAction[] {
  const points = args.pageSummaries
    .slice(0, 6)
    .map(
      (p) =>
        `Page ${p.pageNumber} covered: ${p.summary.replace(/\s+/g, " ").slice(0, 180)}`,
    );
  const elementIds = points.map((_, index) => `summary_${index + 1}`);
  const out: TeachingAction[] = [
    {
      type: "visualization_set",
      id: "act_001_summary_visualization",
      config: {
        kind: "concept_map",
        title: args.sceneTitle,
        summary: `Quick recap of ${args.documentTitle}.`,
        elements: points.map((point, index) => ({
          id: elementIds[index],
          label: `Page ${index + 1}`,
          description: point,
          group: "Recap",
        })),
        connections: elementIds.slice(1).map((id, index) => ({
          from: elementIds[index],
          to: id,
          label: "then",
        })),
        steps: points.map((point, index) => ({
          id: `summary_step_${index + 1}`,
          title: `Page ${index + 1}`,
          narration: point,
          elementIds: [elementIds[index]],
        })),
      },
    },
    {
      type: "visualization_reveal",
      id: "act_002_summary_reveal",
      elementIds,
    },
    {
      type: "speech",
      id: "act_003_summary_intro",
      text: `Quick recap of ${args.documentTitle}. ${args.sceneObjective}`,
      targetIds: [],
    },
  ];
  let idx = 4;
  for (const [index, point] of points.entries()) {
    out.push({
      type: "visualization_focus",
      id: `act_${String(idx++).padStart(3, "0")}_focus`,
      stepId: `summary_step_${index + 1}`,
      elementIds: [elementIds[index]],
    });
    out.push({
      type: "speech",
      id: `act_${String(idx++).padStart(3, "0")}_speech`,
      text: point,
      targetIds: [],
    });
  }
  return out;
}

async function attachActivitySceneAudio(
  ctx: ActionCtx,
  args: { sceneTitle: string; actions: SceneActionDraft[] },
): Promise<SceneActionDraft[]> {
  const stored: StoredSpeechActionAudio[] = [];
  try {
    for (const draft of args.actions) {
      if (draft.actionType !== "speech") continue;
      const text = draft.text?.trim();
      if (!text) continue;

      const tts = await synthesizeSpeechAction({ text });
      const audioStorageId = await storeAudioBytes(
        ctx,
        tts.audioBytes,
        tts.mimeType,
      );
      const audioUrl = await ctx.storage.getUrl(audioStorageId);
      if (!audioUrl) throw new Error("Could not create URL for action audio.");
      stored.push({
        draft,
        audioStorageId,
        audioUrl,
        duration: Math.max(0.25, tts.durationSeconds),
        voice: tts.voice,
        provider: tts.provider,
      });
    }
  } catch (err) {
    await cleanupStoredActionAudio(ctx, stored);
    throw new Error(
      `Activity scene TTS failed for "${args.sceneTitle}": ${serializeError(err)}`,
    );
  }

  const byActionId = new Map(stored.map((s) => [s.draft.actionId, s]));
  return assignActivityTimings(args.actions, byActionId);
}

function assignActivityTimings(
  actions: SceneActionDraft[],
  audioByActionId?: Map<string, StoredSpeechActionAudio>,
): SceneActionDraft[] {
  // Walk actions in order. Speech actions occupy their audio duration. Visual
  // and gate actions fire at the current cursor so they do not create dead air.
  let cursor = 0;
  return actions.map((draft) => {
    if (draft.actionType === "speech") {
      const audio = audioByActionId?.get(draft.actionId);
      const duration = audio
        ? audio.duration
        : Math.max(1, estimateSpeechSeconds(draft.text ?? ""));
      const start = cursor;
      const end = start + duration;
      cursor = end;
      return {
        ...draft,
        audioStorageId: audio?.audioStorageId,
        audioUrl: audio?.audioUrl,
        audioScope: audio ? "speech_action" : "none",
        duration,
        start,
        end,
        actionJson: audio
          ? patchActivitySpeechJson(draft, {
              audioUrl: audio.audioUrl,
              duration,
              start,
              end,
              audioProvider: audio.provider,
              audioVoice: audio.voice,
            })
          : draft.actionJson,
      };
    }
    // Non-speech action: small overlap window so the player can flash visuals
    // alongside narration. Drawing actions need a tiny visible duration.
    const duration = 0.05;
    const start = cursor;
    const end = start + duration;
    return { ...draft, duration, start, end };
  });
}

function patchActivitySpeechJson(
  draft: SceneActionDraft,
  patch: {
    audioUrl: string;
    duration: number;
    start: number;
    end: number;
    audioProvider: string;
    audioVoice: string;
  },
): string {
  try {
    const parsed = JSON.parse(draft.actionJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return JSON.stringify({
        ...parsed,
        audioUrl: patch.audioUrl,
        audioStart: 0,
        audioEnd: patch.duration,
        timelineStart: patch.start,
        timelineEnd: patch.end,
        audioProvider: patch.audioProvider,
        audioVoice: patch.audioVoice,
        audioScope: "speech_action",
      });
    }
  } catch {
    /* fall through */
  }
  return draft.actionJson;
}

function estimateSpeechSeconds(text: string): number {
  // ~ 3 words/sec ≈ 16 chars/sec for English narration.
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1.2, words / 3);
}

