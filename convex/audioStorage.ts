"use node";

import type { ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

// Persist raw audio bytes to Convex storage and return the storage id.
// Shared by the lesson narration pipeline (processing.ts) and the tutor's
// spoken pointing answers (chatActions.ts).
export async function storeAudioBytes(
  ctx: ActionCtx,
  audioBytes: Uint8Array,
  mimeType: string,
): Promise<Id<"_storage">> {
  // Copy into a fresh ArrayBuffer so the Blob constructor types accept it.
  const audioCopy = new Uint8Array(audioBytes.byteLength);
  audioCopy.set(audioBytes);
  return await ctx.storage.store(
    new Blob([audioCopy.buffer], { type: mimeType }),
  );
}
