import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  actionAudioScope,
  documentStatus,
  jobType,
  lessonSceneType,
  pageTargetKind,
  sceneActionType,
} from "./schema";

const PIPELINE_VERSION = "openmaic-actions-v1" as const;
const LANGUAGE_DIRECTIVE = "English";

const sceneActionDraftValidator = v.object({
  actionId: v.string(),
  actionType: sceneActionType,
  targetKey: v.optional(v.string()),
  targetKeys: v.optional(v.array(v.string())),
  text: v.optional(v.string()),
  audioStorageId: v.optional(v.id("_storage")),
  audioUrl: v.optional(v.string()),
  audioScope: v.optional(actionAudioScope),
  duration: v.optional(v.number()),
  start: v.optional(v.number()),
  end: v.optional(v.number()),
  actionJson: v.string(),
  source: v.union(
    v.literal("ai"),
    v.literal("derived_overlay"),
    v.literal("fallback"),
    v.literal("manual"),
  ),
  validated: v.boolean(),
  validationErrorsJson: v.optional(v.string()),
  layoutWarningsJson: v.optional(v.string()),
});

// ---- Document-level helpers ----
export const _getDocument = internalQuery({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    return await ctx.db.get(documentId);
  },
});

export const _setStatus = internalMutation({
  args: {
    documentId: v.id("documents"),
    status: documentStatus,
    progressPercent: v.number(),
    processingStage: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // The document may have been deleted while a background job was still
    // running — silently skip rather than crash on a nonexistent row.
    if (!(await ctx.db.get(args.documentId))) return;
    await ctx.db.patch(args.documentId, {
      status: args.status,
      progressPercent: args.progressPercent,
      processingStage: args.processingStage,
      errorMessage: args.errorMessage,
      updatedAt: Date.now(),
    });
  },
});

export const _setPageCount = internalMutation({
  args: { documentId: v.id("documents"), pageCount: v.number() },
  handler: async (ctx, { documentId, pageCount }) => {
    await ctx.db.patch(documentId, { pageCount, updatedAt: Date.now() });
  },
});

// ---- Page lifecycle ----
export const _upsertPage = internalMutation({
  args: {
    documentId: v.id("documents"),
    pageNumber: v.number(),
    width: v.number(),
    height: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("documentPages")
      .withIndex("by_document_page", (q) =>
        q.eq("documentId", args.documentId).eq("pageNumber", args.pageNumber),
      )
      .first();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        width: args.width,
        height: args.height,
        updatedAt: now,
      });
      return existing._id;
    }
    return await ctx.db.insert("documentPages", {
      documentId: args.documentId,
      pageNumber: args.pageNumber,
      width: args.width,
      height: args.height,
      textExtracted: false,
      analyzed: false,
      audioGenerated: false,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const _savePageExplanation = internalMutation({
  args: {
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
    pageSummary: v.string(),
    teachingGoal: v.optional(v.string()),
    difficulty: v.optional(v.string()),
    narrationText: v.string(),
    narrationSegmentsJson: v.string(),
    importantRegionsJson: v.string(),
    aiModel: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // Skip if the page/document was deleted mid-processing.
    if (!(await ctx.db.get(args.pageId))) return;
    const existing = await ctx.db
      .query("pageExplanations")
      .withIndex("by_page", (q) => q.eq("pageId", args.pageId))
      .first();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        pageSummary: args.pageSummary,
        teachingGoal: args.teachingGoal,
        difficulty: args.difficulty,
        narrationText: args.narrationText,
        narrationSegmentsJson: args.narrationSegmentsJson,
        importantRegionsJson: args.importantRegionsJson,
        aiModel: args.aiModel,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("pageExplanations", {
        ...args,
        createdAt: now,
        updatedAt: now,
      });
    }
    await ctx.db.patch(args.pageId, { analyzed: true, updatedAt: now });
  },
});

export const _replacePageTextBlocks = internalMutation({
  args: {
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
    blocks: v.array(
      v.object({
        blockKey: v.string(),
        text: v.string(),
        x: v.number(),
        y: v.number(),
        width: v.number(),
        height: v.number(),
        blockType: v.optional(
          v.union(
            v.literal("heading"),
            v.literal("paragraph"),
            v.literal("caption"),
            v.literal("table"),
            v.literal("formula"),
            v.literal("unknown"),
          ),
        ),
        confidence: v.optional(v.number()),
        order: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const previous = await ctx.db
      .query("pageTextBlocks")
      .withIndex("by_page", (q) => q.eq("pageId", args.pageId))
      .take(1000);
    for (const row of previous) await ctx.db.delete(row._id);

    const now = Date.now();
    for (const block of args.blocks) {
      await ctx.db.insert("pageTextBlocks", {
        documentId: args.documentId,
        pageId: args.pageId,
        pageNumber: args.pageNumber,
        blockKey: block.blockKey,
        text: block.text,
        x: block.x,
        y: block.y,
        width: block.width,
        height: block.height,
        blockType: block.blockType,
        confidence: block.confidence,
        order: block.order,
        createdAt: now,
      });
    }

    await ctx.db.patch(args.pageId, { textExtracted: true, updatedAt: now });
  },
});

export const _replacePageTargets = internalMutation({
  args: {
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
    targets: v.array(
      v.object({
        targetKey: v.string(),
        kind: pageTargetKind,
        label: v.string(),
        text: v.optional(v.string()),
        x: v.number(),
        y: v.number(),
        width: v.number(),
        height: v.number(),
        order: v.number(),
        source: v.union(
          v.literal("pdf_text"),
          v.literal("vision"),
          v.literal("ai_region"),
          v.literal("ocr"),
          v.literal("fallback"),
        ),
        confidence: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const previous = await ctx.db
      .query("pageTargets")
      .withIndex("by_page", (q) => q.eq("pageId", args.pageId))
      .take(500);
    for (const row of previous) await ctx.db.delete(row._id);

    const now = Date.now();
    for (const target of args.targets) {
      await ctx.db.insert("pageTargets", {
        documentId: args.documentId,
        pageId: args.pageId,
        pageNumber: args.pageNumber,
        targetKey: target.targetKey,
        kind: target.kind,
        label: target.label,
        text: target.text,
        x: target.x,
        y: target.y,
        width: target.width,
        height: target.height,
        order: target.order,
        source: target.source,
        confidence: target.confidence,
        createdAt: now,
      });
    }
  },
});

export const _replacePdfScenesForDocument = internalMutation({
  args: {
    documentId: v.id("documents"),
    pages: v.array(
      v.object({
        pageId: v.id("documentPages"),
        pageNumber: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const oldActions = await ctx.db
      .query("sceneActions")
      .withIndex("by_document", (q) => q.eq("documentId", args.documentId))
      .take(2000);
    for (const row of oldActions) {
      await deleteOwnedActionAudio(ctx, row);
      await ctx.db.delete(row._id);
    }

    const oldWidgets = await ctx.db
      .query("interactiveWidgets")
      .withIndex("by_document", (q) => q.eq("documentId", args.documentId))
      .take(200);
    for (const row of oldWidgets) await ctx.db.delete(row._id);

    const oldWhiteboards = await ctx.db
      .query("whiteboardSnapshots")
      .withIndex("by_document", (q) => q.eq("documentId", args.documentId))
      .take(200);
    for (const row of oldWhiteboards) await ctx.db.delete(row._id);

    const oldScenes = await ctx.db
      .query("lessonScenes")
      .withIndex("by_document", (q) => q.eq("documentId", args.documentId))
      .take(500);
    for (const row of oldScenes) await ctx.db.delete(row._id);

    const now = Date.now();
    const sceneIds: { pageNumber: number; sceneId: string }[] = [];
    const sorted = [...args.pages].sort((a, b) => a.pageNumber - b.pageNumber);
    for (const page of sorted) {
      const sceneId = await ctx.db.insert("lessonScenes", {
        documentId: args.documentId,
        pageId: page.pageId,
        pageNumber: page.pageNumber,
        order: page.pageNumber * 10,
        type: "pdf_page",
        title: `Page ${page.pageNumber}`,
        objective: "Teach the visible PDF page content with synchronized focus.",
        sourcePageNumbers: [page.pageNumber],
        contentJson: JSON.stringify({
          renderer: "pdf_page",
          pageId: page.pageId,
          pageNumber: page.pageNumber,
        }),
        pipelineVersion: PIPELINE_VERSION,
        languageDirective: LANGUAGE_DIRECTIVE,
        createdAt: now,
        updatedAt: now,
      });
      sceneIds.push({ pageNumber: page.pageNumber, sceneId });
    }
    return sceneIds;
  },
});

export const _applyLessonPlanScenes = internalMutation({
  args: {
    documentId: v.id("documents"),
    scenes: v.array(
      v.object({
        type: lessonSceneType,
        pageNumber: v.optional(v.number()),
        afterPageNumber: v.optional(v.number()),
        title: v.string(),
        objective: v.string(),
        sourcePageNumbers: v.array(v.number()),
        widgetType: v.optional(
          v.union(
            v.literal("simulation"),
            v.literal("diagram"),
            v.literal("code"),
            v.literal("game"),
            v.literal("visualization3d"),
          ),
        ),
        contentJson: v.string(),
        languageDirective: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const oldScenes = await ctx.db
      .query("lessonScenes")
      .withIndex("by_document", (q) => q.eq("documentId", args.documentId))
      .take(500);
    for (const scene of oldScenes) {
      if (scene.type === "pdf_page") continue;

      const actions = await ctx.db
        .query("sceneActions")
        .withIndex("by_scene", (q) => q.eq("sceneId", scene._id))
        .take(500);
      for (const action of actions) {
        await deleteOwnedActionAudio(ctx, action);
        await ctx.db.delete(action._id);
      }

      const widgets = await ctx.db
        .query("interactiveWidgets")
        .withIndex("by_scene", (q) => q.eq("sceneId", scene._id))
        .take(50);
      for (const widget of widgets) await ctx.db.delete(widget._id);

      const whiteboards = await ctx.db
        .query("whiteboardSnapshots")
        .withIndex("by_scene", (q) => q.eq("sceneId", scene._id))
        .take(50);
      for (const snapshot of whiteboards) await ctx.db.delete(snapshot._id);

      await ctx.db.delete(scene._id);
    }

    const now = Date.now();
    for (const [index, scene] of args.scenes.entries()) {
      const order = (index + 1) * 10;
      if (scene.type === "pdf_page") {
        if (!scene.pageNumber) continue;
        const page = await ctx.db
          .query("documentPages")
          .withIndex("by_document_page", (q) =>
            q.eq("documentId", args.documentId).eq("pageNumber", scene.pageNumber!),
          )
          .first();
        if (!page) continue;
        const existing = await ctx.db
          .query("lessonScenes")
          .withIndex("by_page", (q) => q.eq("pageId", page._id))
          .first();
        const payload = {
          documentId: args.documentId,
          pageId: page._id,
          pageNumber: scene.pageNumber,
          order,
          type: "pdf_page" as const,
          title: scene.title,
          objective: scene.objective,
          sourcePageNumbers: scene.sourcePageNumbers,
          contentJson: scene.contentJson,
          pipelineVersion: PIPELINE_VERSION,
          languageDirective: scene.languageDirective ?? LANGUAGE_DIRECTIVE,
          updatedAt: now,
        };
        if (existing) {
          await ctx.db.patch(existing._id, payload);
        } else {
          await ctx.db.insert("lessonScenes", {
            ...payload,
            createdAt: now,
          });
        }
        continue;
      }

      const content = enrichActivityContent(scene);
      await ctx.db.insert("lessonScenes", {
        documentId: args.documentId,
        pageNumber: scene.afterPageNumber,
        order,
        type: scene.type,
        title: scene.title,
        objective: scene.objective,
        sourcePageNumbers: scene.sourcePageNumbers,
        contentJson: JSON.stringify(content),
        pipelineVersion: PIPELINE_VERSION,
        languageDirective: scene.languageDirective ?? LANGUAGE_DIRECTIVE,
        createdAt: now,
        updatedAt: now,
      });
    }
  },
});

// Remove a single activity scene and its artifacts. Used when an optional
// activity scene (quiz / widget / visualization / summary) fails to generate so
// it doesn't linger as a broken chapter. PDF page scenes are never dropped.
export const _dropActivityScene = internalMutation({
  args: {
    documentId: v.id("documents"),
    sceneId: v.id("lessonScenes"),
  },
  handler: async (ctx, args) => {
    const scene = await ctx.db.get(args.sceneId);
    if (!scene || scene.documentId !== args.documentId) return;
    if (scene.type === "pdf_page") return;

    const actions = await ctx.db
      .query("sceneActions")
      .withIndex("by_scene", (q) => q.eq("sceneId", scene._id))
      .take(500);
    for (const action of actions) {
      await deleteOwnedActionAudio(ctx, action);
      await ctx.db.delete(action._id);
    }

    const widgets = await ctx.db
      .query("interactiveWidgets")
      .withIndex("by_scene", (q) => q.eq("sceneId", scene._id))
      .take(50);
    for (const widget of widgets) await ctx.db.delete(widget._id);

    const whiteboards = await ctx.db
      .query("whiteboardSnapshots")
      .withIndex("by_scene", (q) => q.eq("sceneId", scene._id))
      .take(50);
    for (const snapshot of whiteboards) await ctx.db.delete(snapshot._id);

    await ctx.db.delete(scene._id);
  },
});

// Writes actions for any scene (PDF page OR activity scene) by sceneId.
// Used for whiteboard / quiz / interactive / summary scenes whose actions
// are generated after the lesson plan has been applied.
export const _replaceSceneActionsForScene = internalMutation({
  args: {
    documentId: v.id("documents"),
    sceneId: v.id("lessonScenes"),
    actions: v.array(sceneActionDraftValidator),
  },
  handler: async (ctx, args) => {
    const scene = await ctx.db.get(args.sceneId);
    if (!scene || scene.documentId !== args.documentId) return;

    const previous = await ctx.db
      .query("sceneActions")
      .withIndex("by_scene", (q) => q.eq("sceneId", scene._id))
      .take(1000);
    for (const row of previous) {
      await deleteOwnedActionAudio(ctx, row);
      await ctx.db.delete(row._id);
    }

    const now = Date.now();
    for (const [index, action] of args.actions.entries()) {
      await ctx.db.insert("sceneActions", {
        documentId: args.documentId,
        sceneId: scene._id,
        pageId: scene.pageId,
        pageNumber: scene.pageNumber,
        order: index,
        actionId: action.actionId,
        actionType: action.actionType,
        targetKey: action.targetKey,
        targetKeys: action.targetKeys,
        text: action.text,
        audioStorageId: action.audioStorageId,
        audioUrl: action.audioUrl,
        audioScope: action.audioScope,
        duration: action.duration,
        start: action.start,
        end: action.end,
        actionJson: action.actionJson,
        source: action.source,
        validated: action.validated,
        validationErrorsJson: action.validationErrorsJson,
        layoutWarningsJson: action.layoutWarningsJson,
        createdAt: now,
        updatedAt: now,
      });
    }
  },
});

export const _saveWidgetForScene = internalMutation({
  args: {
    documentId: v.id("documents"),
    sceneId: v.id("lessonScenes"),
    widgetType: v.union(
      v.literal("simulation"),
      v.literal("diagram"),
      v.literal("code"),
      v.literal("game"),
      v.literal("visualization3d"),
    ),
    title: v.string(),
    summary: v.optional(v.string()),
    html: v.string(),
    outlineJson: v.optional(v.string()),
    configJson: v.optional(v.string()),
    fallbackQuizId: v.optional(v.id("quizzes")),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("interactiveWidgets")
      .withIndex("by_scene", (q) => q.eq("sceneId", args.sceneId))
      .first();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        widgetType: args.widgetType,
        title: args.title,
        summary: args.summary,
        html: args.html,
        outlineJson: args.outlineJson,
        configJson: args.configJson,
        fallbackQuizId: args.fallbackQuizId,
        updatedAt: now,
      });
      return existing._id;
    }
    return await ctx.db.insert("interactiveWidgets", {
      documentId: args.documentId,
      sceneId: args.sceneId,
      widgetType: args.widgetType,
      title: args.title,
      summary: args.summary,
      html: args.html,
      outlineJson: args.outlineJson,
      configJson: args.configJson,
      fallbackQuizId: args.fallbackQuizId,
      createdAt: now,
      updatedAt: now,
    });
  },
});


export const _saveSceneQuiz = internalMutation({
  args: {
    documentId: v.id("documents"),
    sceneId: v.id("lessonScenes"),
    pageNumber: v.optional(v.number()),
    question: v.string(),
    choicesJson: v.string(),
    answer: v.string(),
    explanation: v.string(),
  },
  handler: async (ctx, args) => {
    // For scene quizzes (not the per-page MCQ), we still insert into the
    // quizzes table but omit the pageId so they are scene-scoped.
    const now = Date.now();
    const quizId = await ctx.db.insert("quizzes", {
      documentId: args.documentId,
      pageNumber: args.pageNumber,
      question: args.question,
      type: "mcq",
      choicesJson: args.choicesJson,
      answer: args.answer,
      explanation: args.explanation,
      createdAt: now,
    });
    return quizId;
  },
});

export const _listActivityScenes = internalQuery({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const scenes = await ctx.db
      .query("lessonScenes")
      .withIndex("by_document_order", (q) => q.eq("documentId", documentId))
      .take(500);
    return scenes
      .filter((scene) => scene.type !== "pdf_page")
      .map((scene) => ({
        _id: scene._id,
        type: scene.type,
        order: scene.order,
        title: scene.title,
        objective: scene.objective,
        sourcePageNumbers: scene.sourcePageNumbers,
        contentJson: scene.contentJson,
      }));
  },
});

export const _listAllPageSummaries = internalQuery({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const explanations = await ctx.db
      .query("pageExplanations")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .take(500);
    return explanations
      .map((exp) => ({
        pageNumber: exp.pageNumber,
        summary: exp.pageSummary,
        teachingGoal: exp.teachingGoal ?? "",
        difficulty: exp.difficulty ?? "beginner",
      }))
      .sort((a, b) => a.pageNumber - b.pageNumber);
  },
});

export const _listTargetsForPages = internalQuery({
  args: { documentId: v.id("documents"), pageNumbers: v.array(v.number()) },
  handler: async (ctx, { documentId, pageNumbers }) => {
    const out: {
      pageNumber: number;
      targetKey: string;
      kind: string;
      label: string;
      text?: string;
      x: number;
      y: number;
      width: number;
      height: number;
      order: number;
    }[] = [];
    for (const pn of pageNumbers) {
      const targets = await ctx.db
        .query("pageTargets")
        .withIndex("by_document_page", (q) =>
          q.eq("documentId", documentId).eq("pageNumber", pn),
        )
        .collect();
      targets.sort((a, b) => a.order - b.order);
      for (const t of targets) {
        out.push({
          pageNumber: pn,
          targetKey: t.targetKey,
          kind: t.kind,
          label: t.label,
          text: t.text,
          x: t.x,
          y: t.y,
          width: t.width,
          height: t.height,
          order: t.order,
        });
      }
    }
    return out;
  },
});

export const _replaceSceneActionsForPage = internalMutation({
  args: {
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
    actions: v.array(sceneActionDraftValidator),
  },
  handler: async (ctx, args) => {
    const scene = await ctx.db
      .query("lessonScenes")
      .withIndex("by_page", (q) => q.eq("pageId", args.pageId))
      .first();
    if (!scene) return;

    const previous = await ctx.db
      .query("sceneActions")
      .withIndex("by_scene", (q) => q.eq("sceneId", scene._id))
      .take(1000);
    for (const row of previous) {
      await deleteOwnedActionAudio(ctx, row);
      await ctx.db.delete(row._id);
    }

    const now = Date.now();
    for (const [index, action] of args.actions.entries()) {
      await ctx.db.insert("sceneActions", {
        documentId: args.documentId,
        sceneId: scene._id,
        pageId: args.pageId,
        pageNumber: args.pageNumber,
        order: index,
        actionId: action.actionId,
        actionType: action.actionType,
        targetKey: action.targetKey,
        targetKeys: action.targetKeys,
        text: action.text,
        audioStorageId: action.audioStorageId,
        audioUrl: action.audioUrl,
        audioScope: action.audioScope,
        duration: action.duration,
        start: action.start,
        end: action.end,
        actionJson: action.actionJson,
        source: action.source,
        validated: action.validated,
        validationErrorsJson: action.validationErrorsJson,
        layoutWarningsJson: action.layoutWarningsJson,
        createdAt: now,
        updatedAt: now,
      });
    }
  },
});

export const _saveQuiz = internalMutation({
  args: {
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
    question: v.string(),
    choicesJson: v.string(),
    answer: v.string(),
    explanation: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("quizzes")
      .withIndex("by_page", (q) => q.eq("pageId", args.pageId))
      .first();
    const data = {
      documentId: args.documentId,
      pageId: args.pageId,
      pageNumber: args.pageNumber,
      question: args.question,
      type: "mcq" as const,
      choicesJson: args.choicesJson,
      answer: args.answer,
      explanation: args.explanation,
    };
    if (existing) await ctx.db.patch(existing._id, data);
    else
      await ctx.db.insert("quizzes", {
        ...data,
        createdAt: Date.now(),
      });
  },
});

export const _markPageReady = internalMutation({
  args: { pageId: v.id("documentPages") },
  handler: async (ctx, { pageId }) => {
    if (!(await ctx.db.get(pageId))) return;
    await ctx.db.patch(pageId, {
      analyzed: true,
      audioGenerated: true,
      updatedAt: Date.now(),
    });
  },
});

export const _setPageError = internalMutation({
  args: {
    documentId: v.id("documents"),
    pageNumber: v.number(),
    errorMessage: v.string(),
  },
  handler: async (ctx, { documentId, errorMessage }) => {
    // Record a per-document warning. We deliberately do NOT mark the whole doc
    // failed — other pages may still be usable.
    const doc = await ctx.db.get(documentId);
    if (!doc) return;
    const merged = doc.errorMessage
      ? `${doc.errorMessage}\n${errorMessage}`
      : errorMessage;
    await ctx.db.patch(documentId, {
      errorMessage: merged,
      updatedAt: Date.now(),
    });
  },
});

export const _setDocumentContext = internalMutation({
  args: { documentId: v.id("documents"), documentContextJson: v.string() },
  handler: async (ctx, { documentId, documentContextJson }) => {
    await ctx.db.patch(documentId, {
      documentContextJson,
      updatedAt: Date.now(),
    });
  },
});

export const _listPagesForDocument = internalQuery({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const pages = await ctx.db
      .query("documentPages")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();
    return pages
      .map((page) => ({
        _id: page._id,
        pageNumber: page.pageNumber,
        width: page.width,
        height: page.height,
        analyzed: page.analyzed,
        audioGenerated: page.audioGenerated,
      }))
      .sort((a, b) => a.pageNumber - b.pageNumber);
  },
});

export const _getPageSummary = internalQuery({
  args: { documentId: v.id("documents"), pageNumber: v.number() },
  handler: async (ctx, { documentId, pageNumber }) => {
    const explanation = await ctx.db
      .query("pageExplanations")
      .withIndex("by_document_page", (q) =>
        q.eq("documentId", documentId).eq("pageNumber", pageNumber),
      )
      .first();
    return explanation?.pageSummary ?? "";
  },
});

export const _listQuizPageNumbers = internalQuery({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const quizzes = await ctx.db
      .query("quizzes")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();
    return quizzes
      .map((quiz) => quiz.pageNumber)
      .filter((pageNumber): pageNumber is number => typeof pageNumber === "number");
  },
});

export const _queuePageJobs = internalMutation({
  args: {
    documentId: v.id("documents"),
    ownerId: v.id("users"),
    pageNumbers: v.array(v.number()),
  },
  handler: async (ctx, { documentId, ownerId, pageNumbers }) => {
    const now = Date.now();
    for (const pageNumber of pageNumbers) {
      await ctx.db.insert("processingJobs", {
        documentId,
        ownerId,
        type: "analyze_page",
        status: "queued",
        pageNumber,
        attempt: 0,
        maxAttempts: 3,
        scheduledAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }
  },
});

export const _queueFinalizeJob = internalMutation({
  args: { documentId: v.id("documents"), ownerId: v.id("users") },
  handler: async (ctx, { documentId, ownerId }) => {
    const now = Date.now();
    await ctx.db.insert("processingJobs", {
      documentId,
      ownerId,
      type: "finalize_document",
      status: "queued",
      attempt: 0,
      maxAttempts: 3,
      scheduledAt: now,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const _startProcessingJob = internalMutation({
  args: {
    documentId: v.id("documents"),
    type: jobType,
    pageNumber: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const job = await findLatestProcessingJob(ctx, args);
    if (job) {
      const attempt = job.attempt + 1;
      await ctx.db.patch(job._id, {
        status: "running",
        attempt,
        startedAt: now,
        errorMessage: undefined,
        updatedAt: now,
      });
      return { jobId: job._id, attempt, maxAttempts: job.maxAttempts };
    }

    const doc = await ctx.db.get(args.documentId);
    if (!doc) throw new Error("Document not found");
    const jobId = await ctx.db.insert("processingJobs", {
      documentId: args.documentId,
      ownerId: doc.ownerId,
      type: args.type,
      status: "running",
      pageNumber: args.pageNumber,
      attempt: 1,
      maxAttempts: 3,
      scheduledAt: now,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    return { jobId, attempt: 1, maxAttempts: 3 };
  },
});

export const _finishProcessingJob = internalMutation({
  args: {
    documentId: v.id("documents"),
    type: jobType,
    pageNumber: v.optional(v.number()),
    status: v.union(v.literal("completed"), v.literal("failed")),
    errorMessage: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const job = await findLatestProcessingJob(ctx, args);
    if (!job) return;
    await ctx.db.patch(job._id, {
      status: args.status,
      errorMessage: args.errorMessage,
      completedAt: Date.now(),
      updatedAt: Date.now(),
    });
  },
});

async function findLatestProcessingJob(
  ctx: MutationCtx,
  args: {
    documentId: Doc<"documents">["_id"];
    type: Doc<"processingJobs">["type"];
    pageNumber?: number;
  },
) {
  const jobs = await ctx.db
    .query("processingJobs")
    .withIndex("by_document_type", (q) =>
      q.eq("documentId", args.documentId).eq("type", args.type),
    )
    .order("desc")
    .take(100);
  return (
    jobs.find((job) =>
      args.pageNumber == null
        ? job.pageNumber == null
        : job.pageNumber === args.pageNumber,
    ) ?? null
  );
}

function enrichActivityContent(scene: {
  type: string;
  afterPageNumber?: number;
  widgetType?: string;
  contentJson: string;
}) {
  let parsed: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(scene.contentJson);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    parsed = {};
  }
  return {
    ...parsed,
    renderer: parsed.renderer ?? scene.type,
    afterPageNumber: scene.afterPageNumber ?? parsed.afterPageNumber ?? null,
    widgetType: scene.widgetType ?? parsed.widgetType ?? null,
  };
}

async function deleteOwnedActionAudio(
  ctx: MutationCtx,
  action: Doc<"sceneActions">,
) {
  if (!action.audioStorageId || !actionOwnsSpeechAudio(action)) return;
  try {
    await ctx.storage.delete(action.audioStorageId);
  } catch {
    /* ignore cleanup failures */
  }
}

function actionOwnsSpeechAudio(action: Doc<"sceneActions">): boolean {
  if (action.audioScope === "speech_action") return true;
  try {
    const parsed = JSON.parse(action.actionJson) as { audioScope?: unknown };
    return parsed.audioScope === "speech_action";
  } catch {
    return false;
  }
}
