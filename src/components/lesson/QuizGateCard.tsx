"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CheckCircle2, ListChecks, Loader2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export interface QuizGateCardProps {
  quiz: {
    _id: string;
    question: string;
    type: string;
    choices: unknown[];
    answer: string;
    explanation: string;
  };
  /** Called once the learner has submitted an answer. The engine should
   *  continue playback when the host signals via continueAfterWait. */
  onContinue: () => void;
  /** Optional auto-advance delay after submission (ms). */
  autoAdvanceAfterMs?: number;
}

const LETTERS = ["A", "B", "C", "D", "E", "F"] as const;

export function QuizGateCard({
  quiz,
  onContinue,
  autoAdvanceAfterMs = 4500,
}: QuizGateCardProps) {
  const submitAttempt = useMutation(api.quizzes.submitAttempt);
  const choices = (quiz.choices as string[]).filter(
    (c): c is string => typeof c === "string",
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{
    correct: boolean;
    answer: string;
    explanation: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Countdown ticker so the Continue button can show how long until it
  // auto-advances after a submission.
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const advanceTimerRef = useRef<number | null>(null);
  const tickTimerRef = useRef<number | null>(null);

  const correct = submitted && (result?.correct ?? picked === quiz.answer);
  const answer = result?.answer ?? quiz.answer;
  const explanation = result?.explanation ?? quiz.explanation;

  // Pre-compute lookup of which raw choice string corresponds to a labelled
  // letter. We strip a leading "A) " / "B." / etc. so the option body reads
  // cleanly even when the source content embeds the letter inside the text.
  const stripChoiceLabel = (choice: string, fallbackLetter: string) => {
    const trimmed = choice.trim();
    const m = trimmed.match(/^\(?([A-Da-d])[\.\):]\s+(.*)$/);
    if (m) return { letter: m[1].toUpperCase(), body: m[2] };
    return { letter: fallbackLetter, body: trimmed };
  };

  // Detect whether a stored choice matches the canonical answer string. We
  // compare normalized forms so a stored answer like "A) foo" still matches a
  // choice "A) foo" or "foo" depending on how the upstream model phrased it.
  const isAnswer = (choice: string) =>
    normalize(choice) === normalize(answer) ||
    normalize(stripChoiceLabel(choice, "").body) ===
      normalize(stripChoiceLabel(answer, "").body);

  useEffect(() => {
    return () => {
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
      }
      if (tickTimerRef.current !== null) {
        window.clearInterval(tickTimerRef.current);
      }
    };
  }, []);

  const handleSubmit = async (choice: string) => {
    if (submitting || submitted) return;
    setPicked(choice);
    setSubmitting(true);
    setError(null);
    try {
      const saved = await submitAttempt({
        quizId: quiz._id as Id<"quizzes">,
        answer: choice,
      });
      setResult(saved);
      setSubmitted(true);
      if (autoAdvanceAfterMs > 0) {
        const seconds = Math.ceil(autoAdvanceAfterMs / 1000);
        setSecondsLeft(seconds);
        tickTimerRef.current = window.setInterval(() => {
          setSecondsLeft((prev) => (prev === null ? null : Math.max(0, prev - 1)));
        }, 1000);
        advanceTimerRef.current = window.setTimeout(() => {
          if (tickTimerRef.current !== null) {
            window.clearInterval(tickTimerRef.current);
            tickTimerRef.current = null;
          }
          onContinue();
        }, autoAdvanceAfterMs);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitted(false);
      setPicked(null);
    } finally {
      setSubmitting(false);
    }
  };

  const continueNow = () => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
    if (tickTimerRef.current !== null) {
      window.clearInterval(tickTimerRef.current);
      tickTimerRef.current = null;
    }
    onContinue();
  };

  return (
    <div
      className={cn(
        "w-full overflow-hidden rounded-xl border bg-white shadow-lg",
        "border-slate-200 ring-1 ring-black/5",
      )}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-md bg-amber-100 text-amber-700">
            <ListChecks className="h-4 w-4" />
          </span>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-amber-700">
              Knowledge check
            </p>
            <p className="text-[11px] text-slate-500">
              Pick the answer to see if it&apos;s right.
            </p>
          </div>
        </div>
        {submitted && (
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1",
              correct
                ? "bg-emerald-50 text-emerald-700 ring-emerald-200"
                : "bg-red-50 text-red-700 ring-red-200",
            )}
          >
            {correct ? (
              <CheckCircle2 className="h-3 w-3" />
            ) : (
              <XCircle className="h-3 w-3" />
            )}
            {correct ? "Correct" : "Not quite"}
          </span>
        )}
      </div>

      {/* Question + choices */}
      <div className="space-y-4 px-4 py-4 sm:px-5 sm:py-5">
        <p className="text-base font-semibold leading-snug text-slate-950 sm:text-[17px]">
          {quiz.question}
        </p>

        <div className="grid gap-2">
          {choices.map((choice, idx) => {
            const { letter, body } = stripChoiceLabel(
              choice,
              LETTERS[idx] ?? `${idx + 1}`,
            );
            const isPicked = picked === choice;
            const correctChoice = isAnswer(choice);
            const isCorrectReveal = submitted && correctChoice;
            const isWrongReveal = submitted && isPicked && !correctChoice;
            const muted = submitted && !correctChoice && !isPicked;

            return (
              <button
                key={choice}
                type="button"
                disabled={submitted || submitting}
                onClick={() => void handleSubmit(choice)}
                aria-pressed={isPicked}
                className={cn(
                  "group flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left text-sm transition-all",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40",
                  !submitted && !submitting &&
                    "hover:border-slate-300 hover:bg-slate-50 active:scale-[0.998]",
                  submitting && isPicked && "border-slate-900 bg-slate-900/[0.04]",
                  isCorrectReveal
                    ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                    : isWrongReveal
                      ? "border-red-300 bg-red-50 text-red-900"
                      : isPicked && !submitted
                        ? "border-slate-900 bg-slate-900/[0.04] text-slate-950 shadow-sm"
                        : "border-slate-200 bg-white text-slate-800",
                  muted && "opacity-60",
                )}
              >
                <span
                  className={cn(
                    "mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full border text-[12px] font-semibold transition-colors",
                    isCorrectReveal
                      ? "border-emerald-400 bg-emerald-100 text-emerald-800"
                      : isWrongReveal
                        ? "border-red-400 bg-red-100 text-red-800"
                        : submitting && isPicked
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 bg-white text-slate-700 group-hover:border-slate-400",
                  )}
                >
                  {isCorrectReveal ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : isWrongReveal ? (
                    <XCircle className="h-4 w-4" />
                  ) : submitting && isPicked ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    letter
                  )}
                </span>
                <span className="min-w-0 flex-1 leading-relaxed">{body}</span>
              </button>
            );
          })}
        </div>

        {/* Footer */}
        {!submitted ? (
          <p className="pt-1 text-center text-[11px] text-slate-500">
            Tap an answer to check it instantly.
          </p>
        ) : (
          <div className="space-y-3 pt-1">
            {explanation && (
              <div
                className={cn(
                  "rounded-lg border p-3 text-[13px] leading-relaxed",
                  correct
                    ? "border-emerald-200 bg-emerald-50/60 text-emerald-900"
                    : "border-amber-200 bg-amber-50/70 text-amber-900",
                )}
              >
                <p className="text-[10px] font-semibold uppercase tracking-wider opacity-80">
                  {correct ? "Why this is right" : "Quick note"}
                </p>
                <p className="mt-0.5">{explanation}</p>
              </div>
            )}

            <div className="flex flex-col items-center gap-2 sm:flex-row sm:justify-between">
              <p className="text-[11px] text-slate-500">
                {secondsLeft && secondsLeft > 0
                  ? `Continuing in ${secondsLeft}s…`
                  : "Continuing the lesson…"}
              </p>
              <button
                type="button"
                onClick={continueNow}
                className={cn(
                  "inline-flex h-9 w-full items-center justify-center gap-2 rounded-md bg-slate-950 px-4 text-sm font-semibold text-white shadow-sm transition-colors sm:w-auto",
                  "hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40",
                )}
              >
                Continue lesson
              </button>
            </div>
          </div>
        )}

        {error && (
          <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function normalize(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}
