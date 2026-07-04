"use node";

import { v } from "convex/values";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { generateSimulationHtml } from "./simulationGeneration";
import { assertGenerationEnabled } from "./demoFlag";

// Generate a playable interactive simulation for a concept, grounded in the PDF.
// Returned directly (ephemeral) and rendered in the sandboxed widget iframe.
export const requestSimulation = action({
  args: {
    documentId: v.id("documents"),
    currentPageNumber: v.number(),
    key: v.string(),
    title: v.string(),
    details: v.optional(v.string()),
    sourcePageNumbers: v.optional(v.array(v.number())),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{ title: string; html: string } | null> => {
    const title = args.title.trim();
    if (!title || !args.key) return null;

    // Reuse a cached simulation instead of rebuilding it on every play.
    const cached = await ctx.runQuery(internal.simulations._getCached, {
      documentId: args.documentId,
      key: args.key,
    });
    if (cached && cached.status === "ready") {
      return { title: cached.title, html: cached.html };
    }

    // Cached sims can still be watched in explore-only mode, but generating a
    // new one is a live AI call — blocked when the demo is off.
    assertGenerationEnabled();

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

    let html: string;
    try {
      html = await generateSimulationHtml({
        title,
        details: args.details?.trim() ?? "",
        documentTitle: context.documentTitle,
        sourcePageNumbers: args.sourcePageNumbers ?? [],
        pdfBase64,
        pdfMimeType: doc.mimeType || "application/pdf",
      });
    } catch (err) {
      await ctx.runMutation(internal.simulations._saveSimulation, {
        documentId: args.documentId,
        key: args.key,
        title,
        html: "",
        status: "failed",
      });
      throw err;
    }

    await ctx.runMutation(internal.simulations._saveSimulation, {
      documentId: args.documentId,
      key: args.key,
      title,
      html,
      status: "ready",
    });
    return { title, html };
  },
});
