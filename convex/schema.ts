import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Document processing pipeline stages, kept as a single source of truth.
export const documentStatus = v.union(
  v.literal("uploaded"),
  v.literal("queued"),
  v.literal("rendering_pages"),
  v.literal("extracting_text"),
  v.literal("analyzing_pages"),
  v.literal("generating_narration"),
  v.literal("generating_audio"),
  v.literal("generating_overlays"),
  v.literal("ready"),
  v.literal("failed"),
);

export const overlayType = v.union(
  v.literal("pointer"),
  v.literal("spotlight"),
  v.literal("laser"),
  v.literal("highlight"),
  v.literal("circle"),
  v.literal("arrow"),
  v.literal("callout"),
  v.literal("zoom"),
  v.literal("dim-background"),
  v.literal("quiz-popup"),
);

export const pageTargetKind = v.union(
  v.literal("heading"),
  v.literal("definition"),
  v.literal("formula"),
  v.literal("diagram"),
  v.literal("table"),
  v.literal("image"),
  v.literal("caption"),
  v.literal("example"),
  v.literal("key_point"),
  v.literal("paragraph"),
  v.literal("region"),
);

export const lessonSceneType = v.union(
  v.literal("pdf_page"),
  v.literal("visualization"),
  v.literal("whiteboard"),
  v.literal("quiz"),
  v.literal("interactive"),
  v.literal("summary"),
);

export const sceneActionType = v.union(
  v.literal("speech"),
  v.literal("spotlight"),
  v.literal("laser"),
  v.literal("highlight"),
  v.literal("circle"),
  v.literal("arrow"),
  v.literal("callout"),
  v.literal("zoom"),
  v.literal("quiz_gate"),
  v.literal("visualization_set"),
  v.literal("visualization_reveal"),
  v.literal("visualization_focus"),
  v.literal("visualization_clear"),
  v.literal("whiteboard_open"),
  v.literal("whiteboard_draw_text"),
  v.literal("whiteboard_draw_latex"),
  v.literal("whiteboard_draw_shape"),
  v.literal("whiteboard_draw_line"),
  v.literal("whiteboard_draw_chart"),
  v.literal("whiteboard_draw_table"),
  v.literal("whiteboard_draw_code"),
  v.literal("whiteboard_edit_code"),
  v.literal("whiteboard_clear"),
  v.literal("whiteboard_close"),
  v.literal("widget_highlight"),
  v.literal("widget_set_state"),
  v.literal("widget_annotation"),
  v.literal("widget_reveal"),
);

export const lessonProgressStatus = v.union(
  v.literal("idle"),
  v.literal("playing"),
  v.literal("paused"),
  v.literal("waiting_for_quiz"),
  v.literal("waiting_for_widget"),
  v.literal("complete"),
);

export const pipelineVersion = v.union(
  v.literal("legacy-page-v1"),
  v.literal("openmaic-actions-v1"),
);

export const actionAudioScope = v.union(
  v.literal("none"),
  v.literal("page_audio"),
  v.literal("speech_action"),
);

export const jobType = v.union(
  v.literal("process_document"),
  v.literal("render_pages"),
  v.literal("extract_text"),
  v.literal("analyze_page"),
  v.literal("generate_audio"),
  v.literal("generate_overlays"),
  v.literal("finalize_document"),
);

export const jobStatus = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("completed"),
  v.literal("failed"),
);

export const userPlan = v.union(
  v.literal("free"),
  v.literal("pro"),
  v.literal("school"),
  v.literal("admin"),
);

export default defineSchema({
  // -------------------------------------------------------------------
  // users: auth was removed for the portfolio build — this table now holds a
  // single shared "demo" user. `clerkUserId` is reused as its stable key
  // (value "demo-user") so the ownerId columns/indexes keep working without a
  // schema migration.
  // -------------------------------------------------------------------
  users: defineTable({
    clerkUserId: v.string(),
    email: v.optional(v.string()),
    name: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    plan: userPlan,
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_clerk_user_id", ["clerkUserId"]),

  // -------------------------------------------------------------------
  // documents: one uploaded PDF
  // -------------------------------------------------------------------
  documents: defineTable({
    ownerId: v.id("users"),
    title: v.string(),
    originalFileName: v.string(),
    fileStorageId: v.optional(v.id("_storage")),
    fileUrl: v.optional(v.string()),
    mimeType: v.string(),
    fileSize: v.number(),
    pageCount: v.optional(v.number()),
    status: documentStatus,
    progressPercent: v.number(),
    processingStage: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    language: v.optional(v.string()),
    documentContextJson: v.optional(v.string()),
    pipelineVersion: v.optional(pipelineVersion),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_status", ["status"]),

  // -------------------------------------------------------------------
  // documentPages: per-page metadata
  // -------------------------------------------------------------------
  documentPages: defineTable({
    documentId: v.id("documents"),
    pageNumber: v.number(),
    width: v.number(),
    height: v.number(),
    imageStorageId: v.optional(v.id("_storage")),
    thumbnailStorageId: v.optional(v.id("_storage")),
    imageUrl: v.optional(v.string()),
    thumbnailUrl: v.optional(v.string()),
    textExtracted: v.boolean(),
    analyzed: v.boolean(),
    audioGenerated: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_document", ["documentId"])
    .index("by_document_page", ["documentId", "pageNumber"]),

  // -------------------------------------------------------------------
  // pageTextBlocks: extracted text with normalized bounding boxes (0..1)
  // -------------------------------------------------------------------
  pageTextBlocks: defineTable({
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
    blockKey: v.string(), // stable id like "block_001" the AI can reference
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
    createdAt: v.number(),
  })
    .index("by_page", ["pageId"])
    .index("by_document", ["documentId"])
    .index("by_document_page", ["documentId", "pageNumber"]),

  // -------------------------------------------------------------------
  // pageTargets: stable visual targets that AI actions/overlays can cite
  // -------------------------------------------------------------------
  pageTargets: defineTable({
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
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
    createdAt: v.number(),
  })
    .index("by_page", ["pageId"])
    .index("by_document", ["documentId"])
    .index("by_document_page", ["documentId", "pageNumber"]),

  // -------------------------------------------------------------------
  // lessonScenes: ordered lesson graph over original PDF pages + activities
  // -------------------------------------------------------------------
  lessonScenes: defineTable({
    documentId: v.id("documents"),
    pageId: v.optional(v.id("documentPages")),
    pageNumber: v.optional(v.number()),
    order: v.number(),
    type: lessonSceneType,
    title: v.string(),
    objective: v.string(),
    sourcePageNumbers: v.array(v.number()),
    contentJson: v.string(),
    pipelineVersion: v.optional(pipelineVersion),
    languageDirective: v.optional(v.string()),
    validationErrorsJson: v.optional(v.string()),
    layoutWarningsJson: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_document", ["documentId"])
    .index("by_document_order", ["documentId", "order"])
    .index("by_page", ["pageId"]),

  // -------------------------------------------------------------------
  // sceneActions: OpenMAIC-style ordered teaching actions per scene
  // -------------------------------------------------------------------
  sceneActions: defineTable({
    documentId: v.id("documents"),
    sceneId: v.id("lessonScenes"),
    pageId: v.optional(v.id("documentPages")),
    pageNumber: v.optional(v.number()),
    order: v.number(),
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
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_scene", ["sceneId"])
    .index("by_scene_order", ["sceneId", "order"])
    .index("by_document", ["documentId"])
    .index("by_page", ["pageId"]),

  // -------------------------------------------------------------------
  // interactiveWidgets: generated sandboxed widget payloads
  // -------------------------------------------------------------------
  interactiveWidgets: defineTable({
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
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_document", ["documentId"])
    .index("by_scene", ["sceneId"]),

  // -------------------------------------------------------------------
  // whiteboardSnapshots: optional persisted whiteboard scene state
  // -------------------------------------------------------------------
  whiteboardSnapshots: defineTable({
    documentId: v.id("documents"),
    sceneId: v.id("lessonScenes"),
    snapshotJson: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_document", ["documentId"])
    .index("by_scene", ["sceneId"]),

  // -------------------------------------------------------------------
  // pageExplanations: page summary, teaching plan, narration
  // -------------------------------------------------------------------
  pageExplanations: defineTable({
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
    pageSummary: v.string(),
    teachingGoal: v.optional(v.string()),
    difficulty: v.optional(v.string()),
    narrationText: v.string(),
    narrationSegmentsJson: v.string(), // serialized NarrationSegment[]
    importantRegionsJson: v.string(), // serialized ImportantRegion[]
    aiModel: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_page", ["pageId"])
    .index("by_document", ["documentId"])
    .index("by_document_page", ["documentId", "pageNumber"]),

  // -------------------------------------------------------------------
  // pageAudio: TTS-generated narration audio per page
  // -------------------------------------------------------------------
  pageAudio: defineTable({
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
    audioStorageId: v.optional(v.id("_storage")),
    audioUrl: v.optional(v.string()),
    duration: v.number(),
    voice: v.string(),
    provider: v.string(),
    timingProvider: v.optional(v.string()),
    segmentTimingsJson: v.optional(v.string()), // serialized SegmentTiming[]
    createdAt: v.number(),
  })
    .index("by_page", ["pageId"])
    .index("by_document", ["documentId"]),

  // -------------------------------------------------------------------
  // pageOverlays: timeline of synchronized visual overlays
  // -------------------------------------------------------------------
  pageOverlays: defineTable({
    documentId: v.id("documents"),
    pageId: v.id("documentPages"),
    pageNumber: v.number(),
    overlayType,
    start: v.number(),
    end: v.number(),
    x: v.optional(v.number()),
    y: v.optional(v.number()),
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    x2: v.optional(v.number()),
    y2: v.optional(v.number()),
    text: v.optional(v.string()),
    targetBlockKeys: v.optional(v.array(v.string())),
    styleJson: v.optional(v.string()),
    animation: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_page", ["pageId"])
    .index("by_document", ["documentId"])
    .index("by_document_page", ["documentId", "pageNumber"]),

  // -------------------------------------------------------------------
  // quizzes: one MCQ per page (MVP)
  // -------------------------------------------------------------------
  quizzes: defineTable({
    documentId: v.id("documents"),
    pageId: v.optional(v.id("documentPages")),
    pageNumber: v.optional(v.number()),
    question: v.string(),
    type: v.union(
      v.literal("mcq"),
      v.literal("true_false"),
      v.literal("short_answer"),
    ),
    choicesJson: v.optional(v.string()),
    answer: v.string(),
    explanation: v.string(),
    createdAt: v.number(),
  })
    .index("by_document", ["documentId"])
    .index("by_page", ["pageId"]),

  // -------------------------------------------------------------------
  // quizAttempts: persisted learner answers and scores
  // -------------------------------------------------------------------
  quizAttempts: defineTable({
    documentId: v.id("documents"),
    quizId: v.id("quizzes"),
    ownerId: v.id("users"),
    sceneId: v.optional(v.id("lessonScenes")),
    pageId: v.optional(v.id("documentPages")),
    pageNumber: v.optional(v.number()),
    answerJson: v.string(),
    correct: v.boolean(),
    score: v.number(),
    feedback: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_document", ["documentId"])
    .index("by_quiz", ["quizId"])
    .index("by_owner_and_document", ["ownerId", "documentId"]),

  // -------------------------------------------------------------------
  // lessonProgress: current scene/action resume point per learner
  // -------------------------------------------------------------------
  lessonProgress: defineTable({
    documentId: v.id("documents"),
    ownerId: v.id("users"),
    currentSceneId: v.optional(v.id("lessonScenes")),
    currentPageNumber: v.optional(v.number()),
    currentActionOrder: v.optional(v.number()),
    status: lessonProgressStatus,
    updatedAt: v.number(),
  })
    .index("by_owner_and_document", ["ownerId", "documentId"])
    .index("by_document", ["documentId"]),

  // -------------------------------------------------------------------
  // processingJobs: track background work per document/page
  // -------------------------------------------------------------------
  processingJobs: defineTable({
    documentId: v.id("documents"),
    ownerId: v.id("users"),
    type: jobType,
    status: jobStatus,
    pageNumber: v.optional(v.number()),
    attempt: v.number(),
    maxAttempts: v.number(),
    errorMessage: v.optional(v.string()),
    scheduledAt: v.number(),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_document", ["documentId"])
    .index("by_status", ["status"])
    .index("by_document_type", ["documentId", "type"]),

  // -------------------------------------------------------------------
  // chatSessions + chatMessages: ask-AI from a document
  // -------------------------------------------------------------------
  chatSessions: defineTable({
    documentId: v.id("documents"),
    ownerId: v.id("users"),
    title: v.optional(v.string()),
    currentPageNumber: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_document", ["documentId"]),

  chatMessages: defineTable({
    sessionId: v.id("chatSessions"),
    documentId: v.id("documents"),
    role: v.union(
      v.literal("user"),
      v.literal("assistant"),
      v.literal("system"),
    ),
    content: v.string(),
    sourcePages: v.optional(v.array(v.number())),
    referencedTargetKeys: v.optional(v.array(v.string())),
    // JSON-serialized TutorPoint[] ({ targetId, say }) for the on-PDF pointing
    // walkthrough the tutor can play over the current page.
    pointingSequenceJson: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_session", ["sessionId"]),

  // -------------------------------------------------------------------
  // simulations: cached, playable interactive HTML sims per visual topic.
  // `key` is a stable per-topic id (the visualization scene id) so a sim is
  // generated once and reused instead of rebuilt on every play.
  // -------------------------------------------------------------------
  simulations: defineTable({
    documentId: v.id("documents"),
    key: v.string(),
    title: v.string(),
    html: v.string(),
    status: v.union(v.literal("ready"), v.literal("failed")),
    createdAt: v.number(),
  })
    .index("by_document", ["documentId"])
    .index("by_document_key", ["documentId", "key"]),
});
