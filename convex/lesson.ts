import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { getCurrentUserOrNull, getOrCreateUser } from "./users";
import { lessonProgressStatus } from "./schema";

// List pages (lightweight) for a document - used by the navigator/strip.
export const listPages = query({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const user = await getCurrentUserOrNull(ctx);
    if (!user) return [];
    const doc = await ctx.db.get(documentId);
    if (!doc) return [];

    const pages = await ctx.db
      .query("documentPages")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();
    pages.sort((a, b) => a.pageNumber - b.pageNumber);

    return pages.map((p) => ({
      _id: p._id,
      pageNumber: p.pageNumber,
      width: p.width,
      height: p.height,
      thumbnailUrl: p.thumbnailUrl ?? null,
      analyzed: p.analyzed,
      audioGenerated: p.audioGenerated,
    }));
  },
});

export const listScenes = query({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const user = await getCurrentUserOrNull(ctx);
    if (!user) return [];
    const doc = await ctx.db.get(documentId);
    if (!doc) return [];

    const scenes = await ctx.db
      .query("lessonScenes")
      .withIndex("by_document_order", (q) => q.eq("documentId", documentId))
      .take(500);

    // Pull every page's audio + every scene's actions in one shot so we can
    // attach a duration to each scene. The combined timeline in the player
    // uses these to size each chapter segment proportionally (YouTube-style
    // chaptered scrubber).
    const pageAudios = await ctx.db
      .query("pageAudio")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();
    const pageAudioByPageId = new Map<string, number>();
    for (const audio of pageAudios) {
      const pid = String(audio.pageId);
      const prev = pageAudioByPageId.get(pid) ?? 0;
      // Multiple rows per page are unusual but defensively keep the largest.
      if (audio.duration > prev) pageAudioByPageId.set(pid, audio.duration);
    }

    const sceneActionRows = await ctx.db
      .query("sceneActions")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();
    const actionDurationByScene = new Map<string, number>();
    for (const action of sceneActionRows) {
      const sid = String(action.sceneId);
      // Prefer explicit end (cumulative); fall back to summed action duration.
      const candidate =
        typeof action.end === "number" && typeof action.start === "number"
          ? action.end
          : (actionDurationByScene.get(sid) ?? 0) + (action.duration ?? 0);
      const prev = actionDurationByScene.get(sid) ?? 0;
      if (candidate > prev) actionDurationByScene.set(sid, candidate);
    }

    return scenes.map((scene) => {
      const pid = scene.pageId ? String(scene.pageId) : null;
      const audioDuration = pid ? pageAudioByPageId.get(pid) ?? null : null;
      const actionDuration = actionDurationByScene.get(String(scene._id)) ?? null;
      // For pdf_page scenes prefer the audio duration (it's the master clock);
      // for activity scenes the cumulative action timeline is the only source.
      const durationSec =
        scene.type === "pdf_page"
          ? audioDuration ?? actionDuration ?? null
          : actionDuration ?? audioDuration ?? null;
      return {
        _id: scene._id,
        type: scene.type,
        order: scene.order,
        title: scene.title,
        objective: scene.objective,
        pageId: scene.pageId ?? null,
        pageNumber: scene.pageNumber ?? null,
        sourcePageNumbers: scene.sourcePageNumbers,
        pipelineVersion: scene.pipelineVersion ?? doc.pipelineVersion ?? "legacy-page-v1",
        languageDirective: scene.languageDirective ?? null,
        content: safeJsonObject(scene.contentJson),
        durationSec,
      };
    });
  },
});

// ---------------------------------------------------------------------
// Per-page readiness summary used to enable progressive lesson playback.
// A page is "ready" once it has been analyzed AND its audio has been
// generated (which is when its sceneActions are written and overlays are
// timed). Lets the dashboard unlock the lesson as early as 30% of pages
// done, while showing per-chapter availability inside the player.
// ---------------------------------------------------------------------
export const getReadinessSummary = query({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const user = await getCurrentUserOrNull(ctx);
    if (!user) return null;
    const doc = await ctx.db.get(documentId);
    if (!doc) return null;

    const pages = await ctx.db
      .query("documentPages")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();
    pages.sort((a, b) => a.pageNumber - b.pageNumber);

    // Newest analyze_page job per page, used to surface "failed" without
    // adding a column to documentPages.
    const analyzeJobs = await ctx.db
      .query("processingJobs")
      .withIndex("by_document_type", (q) =>
        q.eq("documentId", documentId).eq("type", "analyze_page"),
      )
      .collect();
    const latestJobByPage = new Map<number, (typeof analyzeJobs)[number]>();
    for (const job of analyzeJobs) {
      if (job.pageNumber === undefined) continue;
      const previous = latestJobByPage.get(job.pageNumber);
      if (!previous || job.updatedAt > previous.updatedAt) {
        latestJobByPage.set(job.pageNumber, job);
      }
    }

    const totalPageCount = doc.pageCount ?? pages.length;
    const perPage = pages.map((page) => {
      const job = latestJobByPage.get(page.pageNumber) ?? null;
      const ready = page.analyzed && page.audioGenerated;
      const failed =
        !ready &&
        job?.status === "failed" &&
        job.attempt >= job.maxAttempts;
      return {
        pageNumber: page.pageNumber,
        ready,
        failed,
      };
    });
    const readyPageCount = perPage.filter((p) => p.ready).length;
    const failedPageCount = perPage.filter((p) => p.failed).length;
    const firstReadyPageNumber =
      perPage.find((p) => p.ready)?.pageNumber ?? null;
    const readyPercent =
      totalPageCount > 0
        ? Math.round((readyPageCount / totalPageCount) * 100)
        : 0;

    return {
      status: doc.status,
      processingStage: doc.processingStage ?? null,
      progressPercent: doc.progressPercent,
      isFullyReady: doc.status === "ready",
      isFailed: doc.status === "failed",
      totalPageCount,
      readyPageCount,
      failedPageCount,
      readyPercent,
      firstReadyPageNumber,
      perPage,
    };
  },
});

export const getLearningPanelData = query({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const user = await getCurrentUserOrNull(ctx);
    if (!user) return null;

    const doc = await ctx.db.get(documentId);
    if (!doc) return null;

    const scenes = await ctx.db
      .query("lessonScenes")
      .withIndex("by_document_order", (q) => q.eq("documentId", documentId))
      .take(500);

    const visualizations = [];
    for (const scene of scenes) {
      if (
        scene.type !== "visualization" &&
        scene.type !== "whiteboard" &&
        scene.type !== "interactive"
      ) {
        continue;
      }

      const widget =
        scene.type === "interactive"
          ? await ctx.db
              .query("interactiveWidgets")
              .withIndex("by_scene", (q) => q.eq("sceneId", scene._id))
              .first()
          : null;

      const actions = await ctx.db
        .query("sceneActions")
        .withIndex("by_scene_order", (q) => q.eq("sceneId", scene._id))
        .take(200);
      const configAction = actions.find(
        (action) => action.actionType === "visualization_set",
      );
      const configJson = configAction
        ? safeJsonObject(configAction.actionJson).config
        : null;

      visualizations.push({
        _id: scene._id,
        type: scene.type,
        order: scene.order,
        title: scene.title,
        objective: scene.objective,
        sourcePageNumbers: scene.sourcePageNumbers,
        config: configJson ?? null,
        widget: widget
          ? {
              _id: widget._id,
              widgetType: widget.widgetType,
              title: widget.title,
              summary: widget.summary ?? null,
              html: widget.html,
            }
          : null,
      });
    }

    const quizzes = await ctx.db
      .query("quizzes")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .take(200);

    const pageSummaries = await ctx.db
      .query("pageExplanations")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .take(300);
    pageSummaries.sort((a, b) => a.pageNumber - b.pageNumber);

    return {
      document: {
        _id: doc._id,
        title: doc.title,
        pageCount: doc.pageCount ?? null,
      },
      visualizations,
      quizzes: quizzes
        .map((quiz) => ({
          _id: quiz._id,
          pageNumber: quiz.pageNumber ?? null,
          question: quiz.question,
          type: quiz.type,
          choices: quiz.choicesJson ? safeJsonArray(quiz.choicesJson) : [],
          answer: quiz.answer,
          explanation: quiz.explanation,
        }))
        .sort((a, b) => (a.pageNumber ?? 9999) - (b.pageNumber ?? 9999)),
      pageSummaries: pageSummaries.map((summary) => ({
        pageNumber: summary.pageNumber,
        pageSummary: summary.pageSummary,
        teachingGoal: summary.teachingGoal ?? null,
      })),
    };
  },
});

// Bundle every piece of data the lesson player needs for one page.
export const getPageLessonData = query({
  args: {
    documentId: v.id("documents"),
    pageNumber: v.number(),
  },
  handler: async (ctx, { documentId, pageNumber }) => {
    const user = await getCurrentUserOrNull(ctx);
    if (!user) return null;

    const doc = await ctx.db.get(documentId);
    if (!doc) return null;

    const page = await ctx.db
      .query("documentPages")
      .withIndex("by_document_page", (q) =>
        q.eq("documentId", documentId).eq("pageNumber", pageNumber),
      )
      .first();
    if (!page) return null;

    const fileUrl = doc.fileStorageId
      ? await ctx.storage.getUrl(doc.fileStorageId)
      : null;

    const explanation = await ctx.db
      .query("pageExplanations")
      .withIndex("by_page", (q) => q.eq("pageId", page._id))
      .first();

    const audio = await ctx.db
      .query("pageAudio")
      .withIndex("by_page", (q) => q.eq("pageId", page._id))
      .first();

    const overlays = await ctx.db
      .query("pageOverlays")
      .withIndex("by_page", (q) => q.eq("pageId", page._id))
      .collect();
    overlays.sort((a, b) => a.start - b.start);

    const targets = await ctx.db
      .query("pageTargets")
      .withIndex("by_page", (q) => q.eq("pageId", page._id))
      .collect();
    targets.sort((a, b) => a.order - b.order);

    const scene = await ctx.db
      .query("lessonScenes")
      .withIndex("by_page", (q) => q.eq("pageId", page._id))
      .first();

    const sceneActions = scene
      ? await ctx.db
          .query("sceneActions")
          .withIndex("by_scene_order", (q) => q.eq("sceneId", scene._id))
          .take(1000)
      : [];

    const quiz = await ctx.db
      .query("quizzes")
      .withIndex("by_page", (q) => q.eq("pageId", page._id))
      .first();

    return {
      document: {
        _id: doc._id,
        title: doc.title,
        pageCount: doc.pageCount ?? null,
        status: doc.status,
        pipelineVersion: doc.pipelineVersion ?? "legacy-page-v1",
        fileUrl,
      },
      page: {
        _id: page._id,
        pageNumber: page.pageNumber,
        width: page.width,
        height: page.height,
        imageUrl: page.imageUrl ?? null,
        thumbnailUrl: page.thumbnailUrl ?? null,
      },
      explanation: explanation
        ? {
            pageSummary: explanation.pageSummary,
            teachingGoal: explanation.teachingGoal ?? null,
            difficulty: explanation.difficulty ?? null,
            narrationText: explanation.narrationText,
            narrationSegments: safeJsonArray(explanation.narrationSegmentsJson),
            importantRegions: safeJsonArray(explanation.importantRegionsJson),
          }
        : null,
      audio: audio
        ? {
            audioUrl: audio.audioUrl ?? null,
            duration: audio.duration,
            voice: audio.voice,
            provider: audio.provider,
            timingProvider: audio.timingProvider ?? null,
            segmentTimings: audio.segmentTimingsJson
              ? safeJsonArray(audio.segmentTimingsJson)
              : [],
          }
        : null,
      overlays: overlays.map((o) => ({
        _id: o._id,
        overlayType: o.overlayType,
        start: o.start,
        end: o.end,
        x: o.x ?? null,
        y: o.y ?? null,
        width: o.width ?? null,
        height: o.height ?? null,
        x2: o.x2 ?? null,
        y2: o.y2 ?? null,
        text: o.text ?? null,
        targetBlockKeys: o.targetBlockKeys ?? [],
        animation: o.animation ?? null,
      })),
      targets: targets.map((t) => ({
        _id: t._id,
        targetKey: t.targetKey,
        kind: t.kind,
        label: t.label,
        text: t.text ?? null,
        x: t.x,
        y: t.y,
        width: t.width,
        height: t.height,
        order: t.order,
        source: t.source,
        confidence: t.confidence,
      })),
      scene: scene
        ? {
            _id: scene._id,
            type: scene.type,
            order: scene.order,
            title: scene.title,
            objective: scene.objective,
            sourcePageNumbers: scene.sourcePageNumbers,
            pipelineVersion:
              scene.pipelineVersion ?? doc.pipelineVersion ?? "legacy-page-v1",
            languageDirective: scene.languageDirective ?? null,
            content: safeJsonObject(scene.contentJson),
          }
        : null,
      sceneActions: sceneActions.map((action) => ({
        _id: action._id,
        order: action.order,
        actionId: action.actionId,
        actionType: action.actionType,
        targetKey: action.targetKey ?? null,
        targetKeys: action.targetKeys ?? [],
        text: action.text ?? null,
        audioUrl: action.audioUrl ?? null,
        audioScope: action.audioScope ?? null,
        duration: action.duration ?? null,
        start: action.start ?? null,
        end: action.end ?? null,
        source: action.source,
        validated: action.validated,
        validationErrors: action.validationErrorsJson
          ? safeJsonArray(action.validationErrorsJson)
          : [],
        layoutWarnings: action.layoutWarningsJson
          ? safeJsonArray(action.layoutWarningsJson)
          : [],
        action: safeJsonObject(action.actionJson),
      })),
      quiz: quiz
        ? {
            _id: quiz._id,
            question: quiz.question,
            type: quiz.type,
            choices: quiz.choicesJson ? safeJsonArray(quiz.choicesJson) : [],
            answer: quiz.answer,
            explanation: quiz.explanation,
          }
        : null,
    };
  },
});

// ---------------------------------------------------------------------
// Scene-level data for non-pdf_page scenes (whiteboard, quiz, interactive, summary).
// ---------------------------------------------------------------------
export const getSceneLessonData = query({
  args: { sceneId: v.id("lessonScenes") },
  handler: async (ctx, { sceneId }) => {
    const user = await getCurrentUserOrNull(ctx);
    if (!user) return null;
    const scene = await ctx.db.get(sceneId);
    if (!scene) return null;
    const doc = await ctx.db.get(scene.documentId);
    if (!doc) return null;

    const sceneActions = await ctx.db
      .query("sceneActions")
      .withIndex("by_scene_order", (q) => q.eq("sceneId", sceneId))
      .take(1000);

    const widget = await ctx.db
      .query("interactiveWidgets")
      .withIndex("by_scene", (q) => q.eq("sceneId", sceneId))
      .first();

    const whiteboardSnapshot = await ctx.db
      .query("whiteboardSnapshots")
      .withIndex("by_scene", (q) => q.eq("sceneId", sceneId))
      .first();

    // Quizzes referenced by quiz_gate actions in this scene.
    const referencedQuizIds = new Set<string>();
    for (const action of sceneActions) {
      try {
        const parsed = JSON.parse(action.actionJson) as { quizId?: string };
        if (parsed.quizId) referencedQuizIds.add(parsed.quizId);
      } catch {
        /* ignore */
      }
    }
    const quizzes = await Promise.all(
      Array.from(referencedQuizIds).map(async (quizId) => {
        try {
          const q = await ctx.db.get(quizId as never);
          if (!q || (q as { documentId?: unknown }).documentId !== scene.documentId) {
            return null;
          }
          const quiz = q as unknown as {
            _id: string;
            question: string;
            type: string;
            choicesJson?: string;
            answer: string;
            explanation: string;
          };
          return {
            _id: quiz._id,
            question: quiz.question,
            type: quiz.type,
            choices: quiz.choicesJson ? safeJsonArray(quiz.choicesJson) : [],
            answer: quiz.answer,
            explanation: quiz.explanation,
          };
        } catch {
          return null;
        }
      }),
    );

    const fileUrl = doc.fileStorageId
      ? await ctx.storage.getUrl(doc.fileStorageId)
      : null;

    return {
      document: {
        _id: doc._id,
        title: doc.title,
        pageCount: doc.pageCount ?? null,
        status: doc.status,
        pipelineVersion: doc.pipelineVersion ?? "legacy-page-v1",
        fileUrl,
      },
      scene: {
        _id: scene._id,
        type: scene.type,
        order: scene.order,
        title: scene.title,
        objective: scene.objective,
        sourcePageNumbers: scene.sourcePageNumbers,
        pipelineVersion: scene.pipelineVersion ?? doc.pipelineVersion ?? "legacy-page-v1",
        languageDirective: scene.languageDirective ?? null,
        content: safeJsonObject(scene.contentJson),
      },
      sceneActions: sceneActions.map((action) => ({
        _id: action._id,
        order: action.order,
        actionId: action.actionId,
        actionType: action.actionType,
        targetKey: action.targetKey ?? null,
        targetKeys: action.targetKeys ?? [],
        text: action.text ?? null,
        audioUrl: action.audioUrl ?? null,
        audioScope: action.audioScope ?? null,
        duration: action.duration ?? null,
        start: action.start ?? null,
        end: action.end ?? null,
        source: action.source,
        validated: action.validated,
        validationErrors: action.validationErrorsJson
          ? safeJsonArray(action.validationErrorsJson)
          : [],
        layoutWarnings: action.layoutWarningsJson
          ? safeJsonArray(action.layoutWarningsJson)
          : [],
        action: safeJsonObject(action.actionJson),
      })),
      widget: widget
        ? {
            _id: widget._id,
            widgetType: widget.widgetType,
            title: widget.title,
            summary: widget.summary ?? null,
            html: widget.html,
            outline: widget.outlineJson
              ? safeJsonObject(widget.outlineJson)
              : null,
            fallbackQuizId: widget.fallbackQuizId ?? null,
          }
        : null,
      whiteboardSnapshot: whiteboardSnapshot
        ? safeJsonObject(whiteboardSnapshot.snapshotJson)
        : null,
      quizzes: quizzes.filter((q): q is NonNullable<typeof q> => q !== null),
    };
  },
});

// ---------------------------------------------------------------------
// Lesson progress: resume point per learner.
// ---------------------------------------------------------------------
export const getLessonProgress = query({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const user = await getCurrentUserOrNull(ctx);
    if (!user) return null;
    const progress = await ctx.db
      .query("lessonProgress")
      .withIndex("by_owner_and_document", (q) =>
        q.eq("ownerId", user._id).eq("documentId", documentId),
      )
      .first();
    if (!progress) return null;
    return {
      currentSceneId: progress.currentSceneId ?? null,
      currentPageNumber: progress.currentPageNumber ?? null,
      currentActionOrder: progress.currentActionOrder ?? null,
      status: progress.status,
      updatedAt: progress.updatedAt,
    };
  },
});

export const updateLessonProgress = mutation({
  args: {
    documentId: v.id("documents"),
    currentSceneId: v.optional(v.id("lessonScenes")),
    currentPageNumber: v.optional(v.number()),
    currentActionOrder: v.optional(v.number()),
    status: lessonProgressStatus,
  },
  handler: async (ctx, args) => {
    const user = await getOrCreateUser(ctx);
    const doc = await ctx.db.get(args.documentId);
    if (!doc) throw new Error("Not found");

    const existing = await ctx.db
      .query("lessonProgress")
      .withIndex("by_owner_and_document", (q) =>
        q.eq("ownerId", user._id).eq("documentId", args.documentId),
      )
      .first();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        currentSceneId: args.currentSceneId,
        currentPageNumber: args.currentPageNumber,
        currentActionOrder: args.currentActionOrder,
        status: args.status,
        updatedAt: now,
      });
      return existing._id;
    }
    return await ctx.db.insert("lessonProgress", {
      documentId: args.documentId,
      ownerId: user._id,
      currentSceneId: args.currentSceneId,
      currentPageNumber: args.currentPageNumber,
      currentActionOrder: args.currentActionOrder,
      status: args.status,
      updatedAt: now,
    });
  },
});

function safeJsonArray(value: string): unknown[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
