import { v } from "convex/values";
import { query, internalQuery, internalMutation } from "./_generated/server";

// Cached, playable simulations for a document (one per visual topic).
// Returns the HTML for ready sims so the Visuals tab can render them without a
// regeneration round-trip.
export const getForDocument = query({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const doc = await ctx.db.get(documentId);
    if (!doc) return [];
    const rows = await ctx.db
      .query("simulations")
      .withIndex("by_document", (q) => q.eq("documentId", documentId))
      .collect();
    return rows.map((row) => ({
      _id: row._id,
      key: row.key,
      title: row.title,
      status: row.status,
      html: row.status === "ready" ? row.html : null,
    }));
  },
});

export const _getCached = internalQuery({
  args: { documentId: v.id("documents"), key: v.string() },
  handler: async (ctx, { documentId, key }) => {
    return await ctx.db
      .query("simulations")
      .withIndex("by_document_key", (q) =>
        q.eq("documentId", documentId).eq("key", key),
      )
      .first();
  },
});

export const _saveSimulation = internalMutation({
  args: {
    documentId: v.id("documents"),
    key: v.string(),
    title: v.string(),
    html: v.string(),
    status: v.union(v.literal("ready"), v.literal("failed")),
  },
  handler: async (ctx, args) => {
    // Skip if the document was deleted while a sim was generating.
    if (!(await ctx.db.get(args.documentId))) return;
    const existing = await ctx.db
      .query("simulations")
      .withIndex("by_document_key", (q) =>
        q.eq("documentId", args.documentId).eq("key", args.key),
      )
      .first();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        title: args.title,
        html: args.html,
        status: args.status,
        createdAt: now,
      });
    } else {
      await ctx.db.insert("simulations", { ...args, createdAt: now });
    }
  },
});
