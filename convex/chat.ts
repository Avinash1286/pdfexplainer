import { v } from "convex/values";
import {
  mutation,
  query,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { getOrCreateUser } from "./users";

// Get-or-create the chat session for a document.
export const getOrCreateSession = mutation({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const user = await getOrCreateUser(ctx);
    const doc = await ctx.db.get(documentId);
    if (!doc) throw new Error("Not found");

    const existing = await ctx.db
      .query("chatSessions")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .first();
    if (existing) return existing._id;

    const now = Date.now();
    return await ctx.db.insert("chatSessions", {
      documentId,
      ownerId: user._id,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const listMessages = query({
  args: { sessionId: v.id("chatSessions") },
  handler: async (ctx, { sessionId }) => {
    const session = await ctx.db.get(sessionId);
    if (!session) return [];
    const messages = await ctx.db
      .query("chatMessages")
      .withIndex("by_session", (q) => q.eq("sessionId", sessionId))
      .collect();
    return messages
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((m) => ({
        _id: m._id,
        role: m.role,
        content: m.content,
        sourcePages: m.sourcePages ?? [],
        referencedTargetKeys: m.referencedTargetKeys ?? [],
        pointingSequence: parsePointingSequence(m.pointingSequenceJson),
        createdAt: m.createdAt,
      }));
  },
});

// Parse the stored pointing walkthrough, tolerating malformed/empty JSON.
// Each step may carry its own spoken clip (audioUrl + duration).
function parsePointingSequence(
  json: string | undefined,
): { targetId: string; say: string; audioUrl?: string; duration?: number }[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    const out: {
      targetId: string;
      say: string;
      audioUrl?: string;
      duration?: number;
    }[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.targetId !== "string" || typeof item.say !== "string") {
        continue;
      }
      out.push({
        targetId: item.targetId,
        say: item.say,
        audioUrl: typeof item.audioUrl === "string" ? item.audioUrl : undefined,
        duration:
          typeof item.duration === "number" ? item.duration : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ---- internal helpers used by the Node action ----
export const _insertMessage = internalMutation({
  args: {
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
    pointingSequenceJson: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    await ctx.db.insert("chatMessages", { ...args, createdAt: now });
    await ctx.db.patch(args.sessionId, { updatedAt: now });
  },
});

export const _buildContext = internalQuery({
  args: {
    documentId: v.id("documents"),
    pageNumber: v.number(),
  },
  handler: async (ctx, { documentId, pageNumber }) => {
    const doc = await ctx.db.get(documentId);
    const documentTitle = doc?.title ?? "Document";

    // Load summaries + page targets for the entire document so the tutor can
    // answer questions about anything in it, not just the current page. The
    // PDF itself is also attached to the prompt as the primary source — the
    // structured summaries and target labels just give the model stable
    // anchors to cite. We sort with the current page first so the model has
    // it most prominently in context, but every page is included.
    const explanations = await ctx.db
      .query("pageExplanations")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();

    const targetsByPage = new Map<
      number,
      {
        targetKey: string;
        kind: string;
        label: string;
        text?: string;
        order: number;
      }[]
    >();
    const allTargets = await ctx.db
      .query("pageTargets")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();
    for (const t of allTargets) {
      const list = targetsByPage.get(t.pageNumber) ?? [];
      list.push({
        targetKey: t.targetKey,
        kind: t.kind,
        label: t.label,
        text: t.text,
        order: t.order,
      });
      targetsByPage.set(t.pageNumber, list);
    }
    for (const list of targetsByPage.values()) {
      list.sort((a, b) => a.order - b.order);
    }

    const allPages: {
      pageNumber: number;
      summary: string;
      narration: string;
      teachingGoal?: string;
      targets: {
        targetKey: string;
        kind: string;
        label: string;
        text?: string;
      }[];
    }[] = explanations
      .map((exp) => ({
        pageNumber: exp.pageNumber,
        summary: exp.pageSummary ?? "",
        narration: exp.narrationText ?? "",
        teachingGoal: exp.teachingGoal,
        targets: (targetsByPage.get(exp.pageNumber) ?? []).map((t) => ({
          targetKey: t.targetKey,
          kind: t.kind,
          label: t.label,
          text: t.text,
        })),
      }))
      .sort((a, b) => a.pageNumber - b.pageNumber);

    // Reorder so the current page is first (the PDF is the source of truth,
    // but the model should still see "where the student is" up front).
    const currentIndex = allPages.findIndex(
      (p) => p.pageNumber === pageNumber,
    );
    const pages =
      currentIndex >= 0
        ? [
            allPages[currentIndex],
            ...allPages.slice(0, currentIndex),
            ...allPages.slice(currentIndex + 1),
          ]
        : allPages;

    return { documentTitle, pages };
  },
});
