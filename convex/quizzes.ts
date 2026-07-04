import { v } from "convex/values";
import { mutation } from "./_generated/server";
import { getOrCreateUser } from "./users";

export const submitAttempt = mutation({
  args: {
    quizId: v.id("quizzes"),
    answer: v.string(),
  },
  handler: async (ctx, { quizId, answer }) => {
    const user = await getOrCreateUser(ctx);
    const quiz = await ctx.db.get(quizId);
    if (!quiz) throw new Error("Quiz not found");

    const doc = await ctx.db.get(quiz.documentId);
    if (!doc) throw new Error("Not found");

    const normalizedAnswer = answer.trim();
    const correct = normalizedAnswer === quiz.answer;
    const scene = quiz.pageId
      ? await ctx.db
          .query("lessonScenes")
          .withIndex("by_page", (q) => q.eq("pageId", quiz.pageId))
          .first()
      : null;

    await ctx.db.insert("quizAttempts", {
      documentId: quiz.documentId,
      quizId,
      ownerId: user._id,
      sceneId: scene?._id,
      pageId: quiz.pageId,
      pageNumber: quiz.pageNumber,
      answerJson: JSON.stringify({ answer: normalizedAnswer }),
      correct,
      score: correct ? 1 : 0,
      feedback: quiz.explanation,
      createdAt: Date.now(),
    });

    return {
      correct,
      answer: quiz.answer,
      explanation: quiz.explanation,
    };
  },
});
