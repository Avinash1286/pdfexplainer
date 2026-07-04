import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { getOrCreateUser } from "./users";
import { assertGenerationEnabled } from "./demoFlag";
import type { Doc, Id } from "./_generated/dataModel";

// Step 1: client asks Convex for a one-shot signed URL to upload the PDF file.
export const createUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    assertGenerationEnabled();
    await getOrCreateUser(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

// Step 2: client POSTs the PDF to the signed URL, gets back a storageId, then
// calls this mutation to create the document record and kick off processing.
export const createDocument = mutation({
  args: {
    title: v.string(),
    originalFileName: v.string(),
    fileStorageId: v.id("_storage"),
    mimeType: v.string(),
    fileSize: v.number(),
  },
  handler: async (ctx, args) => {
    assertGenerationEnabled();
    if (!args.mimeType.toLowerCase().includes("pdf")) {
      throw new Error("Only PDF files are supported");
    }
    // 25 MB cap for MVP, per imp.md
    const MAX_BYTES = 25 * 1024 * 1024;
    if (args.fileSize > MAX_BYTES) {
      throw new Error("PDF must be 25 MB or smaller");
    }

    const user = await getOrCreateUser(ctx);
    const now = Date.now();
    const fileUrl = await ctx.storage.getUrl(args.fileStorageId);

    const documentId: Id<"documents"> = await ctx.db.insert("documents", {
      ownerId: user._id,
      title: args.title.trim() || args.originalFileName,
      originalFileName: args.originalFileName,
      fileStorageId: args.fileStorageId,
      fileUrl: fileUrl ?? undefined,
      mimeType: args.mimeType,
      fileSize: args.fileSize,
      status: "queued",
      progressPercent: 0,
      processingStage: "Queued for processing",
      pipelineVersion: "openmaic-actions-v1",
      createdAt: now,
      updatedAt: now,
    });

    // Create the umbrella processing job.
    await ctx.db.insert("processingJobs", {
      documentId,
      ownerId: user._id,
      type: "process_document",
      status: "queued",
      attempt: 0,
      maxAttempts: 3,
      scheduledAt: now,
      createdAt: now,
      updatedAt: now,
    });

    // Schedule the orchestrator action.
    await ctx.scheduler.runAfter(
      0,
      internal.processing.startDocumentProcessing,
      { documentId },
    );

    return { documentId };
  },
});

// List every generated document (newest first). No auth — the portfolio build
// shows all lessons to every visitor.
export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const docs = await ctx.db.query("documents").order("desc").collect();
    return docs.map((d) => ({
      _id: d._id,
      title: d.title,
      originalFileName: d.originalFileName,
      status: d.status,
      pageCount: d.pageCount ?? null,
      progressPercent: d.progressPercent,
      processingStage: d.processingStage ?? null,
      errorMessage: d.errorMessage ?? null,
      pipelineVersion: d.pipelineVersion ?? "legacy-page-v1",
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    }));
  },
});

// Get a single document (public in the portfolio build).
export const getById = query({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    return (await ctx.db.get(documentId)) ?? null;
  },
});

// Retry a failed document after fixing pipeline/configuration issues.
export const retryProcessing = mutation({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    assertGenerationEnabled();
    const user = await getOrCreateUser(ctx);
    const doc = await ctx.db.get(documentId);
    if (!doc) {
      throw new Error("Not found");
    }
    if (!doc.fileStorageId) {
      throw new Error("Document file missing");
    }

    const now = Date.now();
    await ctx.db.patch(documentId, {
      status: "queued",
      progressPercent: 0,
      processingStage: "Queued for processing",
      errorMessage: undefined,
      pipelineVersion: "openmaic-actions-v1",
      updatedAt: now,
    });

    await ctx.db.insert("processingJobs", {
      documentId,
      ownerId: user._id,
      type: "process_document",
      status: "queued",
      attempt: 0,
      maxAttempts: 3,
      scheduledAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await ctx.scheduler.runAfter(0, internal.processing.startDocumentProcessing, {
      documentId,
    });
  },
});

// Delete a document and every related row + file.
export const deleteDocument = mutation({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    assertGenerationEnabled();
    const doc = await ctx.db.get(documentId);
    if (!doc) {
      throw new Error("Not found");
    }
    await cascadeDelete(ctx, doc);
  },
});

async function cascadeDelete(
  ctx: {
    db: import("./_generated/server").MutationCtx["db"];
    storage: import("./_generated/server").MutationCtx["storage"];
  },
  doc: Doc<"documents">,
) {
  const documentId = doc._id;

  // Collect storage ids to delete after table cleanup.
  const storageIds: Id<"_storage">[] = [];
  if (doc.fileStorageId) storageIds.push(doc.fileStorageId);

  const pages = await ctx.db
    .query("documentPages")
    .withIndex("by_document", (q) => q.eq("documentId", documentId))
    .collect();
  for (const page of pages) {
    if (page.imageStorageId) storageIds.push(page.imageStorageId);
    if (page.thumbnailStorageId) storageIds.push(page.thumbnailStorageId);
  }

  const sceneActions = await ctx.db
    .query("sceneActions")
    .withIndex("by_document", (q) => q.eq("documentId", documentId))
    .collect();
  for (const row of sceneActions) {
    if (row.audioStorageId && sceneActionOwnsAudio(row)) {
      storageIds.push(row.audioStorageId);
    }
    await ctx.db.delete(row._id);
  }

  const tables = [
    "pageTextBlocks",
    "pageTargets",
    "interactiveWidgets",
    "whiteboardSnapshots",
    "lessonScenes",
    "pageExplanations",
    "pageOverlays",
    "quizAttempts",
    "quizzes",
    "lessonProgress",
    "processingJobs",
  ] as const;
  for (const table of tables) {
    const rows = await ctx.db
      .query(table)
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
  }

  const audios = await ctx.db
    .query("pageAudio")
    .withIndex("by_document", (q) => q.eq("documentId", documentId))
    .collect();
  for (const row of audios) {
    if (row.audioStorageId) storageIds.push(row.audioStorageId);
    await ctx.db.delete(row._id);
  }

  // Chat
  const sessions = await ctx.db
    .query("chatSessions")
    .withIndex("by_document", (q) => q.eq("documentId", documentId))
    .collect();
  for (const session of sessions) {
    const messages = await ctx.db
      .query("chatMessages")
      .withIndex("by_session", (q) => q.eq("sessionId", session._id))
      .collect();
    for (const m of messages) {
      // Free the tutor's per-point voice clips referenced by this message.
      for (const id of pointingAudioStorageIds(m.pointingSequenceJson)) {
        storageIds.push(id);
      }
      await ctx.db.delete(m._id);
    }
    await ctx.db.delete(session._id);
  }

  for (const page of pages) await ctx.db.delete(page._id);
  await ctx.db.delete(documentId);

  // Best-effort storage cleanup last (so a storage error doesn't leak rows).
  for (const id of storageIds) {
    try {
      await ctx.storage.delete(id);
    } catch {
      // Ignore — file may already be gone.
    }
  }
}

// Pull the stored tutor voice-clip storage ids out of a message's pointing
// sequence so they can be deleted alongside the message.
function pointingAudioStorageIds(
  json: string | undefined,
): Id<"_storage">[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    const ids: Id<"_storage">[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof item.audioStorageId === "string"
      ) {
        ids.push(item.audioStorageId as Id<"_storage">);
      }
    }
    return ids;
  } catch {
    return [];
  }
}

function sceneActionOwnsAudio(row: Doc<"sceneActions">): boolean {
  if (row.audioScope === "speech_action") return true;
  try {
    const parsed = JSON.parse(row.actionJson) as { audioScope?: unknown };
    return parsed.audioScope === "speech_action";
  } catch {
    return false;
  }
}
