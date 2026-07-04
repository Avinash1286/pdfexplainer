import {
  mutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";

// Auth was removed for the public portfolio build. There are no sign-ins — all
// work is attributed to a single shared "demo" user so the existing ownerId
// columns/indexes keep working, and every visitor sees the same lessons.
const DEMO_USER_KEY = "demo-user";

// Resolve (creating on first use) the single shared demo user.
export async function getOrCreateUser(
  ctx: MutationCtx,
): Promise<Doc<"users">> {
  const existing = await ctx.db
    .query("users")
    .withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", DEMO_USER_KEY))
    .first();
  if (existing) return existing;

  const now = Date.now();
  const id: Id<"users"> = await ctx.db.insert("users", {
    clerkUserId: DEMO_USER_KEY,
    name: "Demo",
    plan: "free",
    createdAt: now,
    updatedAt: now,
  });
  return (await ctx.db.get(id))!;
}

// Query-side lookup (can't create rows). Returns the demo user once it exists —
// `ensureCurrentUser` (called on app load) creates it.
export async function getCurrentUserOrNull(
  ctx: QueryCtx,
): Promise<Doc<"users"> | null> {
  return await ctx.db
    .query("users")
    .withIndex("by_clerk_user_id", (q) => q.eq("clerkUserId", DEMO_USER_KEY))
    .first();
}

// Called by the client on app load to ensure the shared demo user row exists.
export const ensureCurrentUser = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await getOrCreateUser(ctx);
    return { userId: user._id, plan: user.plan };
  },
});
