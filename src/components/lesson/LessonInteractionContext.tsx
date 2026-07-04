"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PlayableSketch } from "../../../convex/aiSchemas";

// One step of the tutor's on-PDF pointing walkthrough. Each step may carry its
// own spoken clip so the walkthrough can play in voice, beat by beat.
export interface TutorPoint {
  targetId: string;
  say: string;
  audioUrl?: string;
  duration?: number;
}

// An active "tutor takes over the page" moment: the lesson pauses while the
// tutor points at a sequence of regions on one page and explains each.
export interface TutorInterjection {
  messageId: string;
  pageNumber: number;
  points: TutorPoint[];
  activeIndex: number;
}

// A page region the student picked to ask about (Feature 3).
export interface TutorTargetRef {
  targetKey: string;
  label: string;
  kind: string;
  text?: string;
  pageNumber: number;
}

// A request (raised by clicking a region) for the Ask panel to focus a target.
// `nonce` makes re-clicking the same region re-trigger consumers.
export interface PendingAsk {
  target: TutorTargetRef;
  nonce: number;
}

// A worked explanation being written out on the board overlay, with the
// current step index (steps reveal one at a time, in sync with narration).
export interface SketchState {
  sketch: PlayableSketch;
  activeIndex: number;
}

interface LessonInteractionValue {
  interjection: TutorInterjection | null;
  /** Begin pointing through `points` on `pageNumber` (starts at index 0). */
  startInterjection: (args: {
    messageId: string;
    pageNumber: number;
    points: TutorPoint[];
  }) => void;
  /** Move to a specific point; clamps to range. */
  goToPoint: (index: number) => void;
  /** Advance to the next point, or end if already on the last one. */
  advancePoint: () => void;
  /** Stop the walkthrough and hand control back to the lesson. */
  endInterjection: () => void;
  /**
   * True while the learner is talking to the tutor (mic open or a voice answer
   * in flight). The lesson pauses so its narration doesn't fight the mic/voice.
   */
  voiceActive: boolean;
  setVoiceActive: (on: boolean) => void;
  /** Whether page targets are clickable to "ask about this" (Feature 3). */
  explainMode: boolean;
  setExplainMode: (on: boolean) => void;
  /** A pending request to ask the tutor about a clicked region. */
  pendingAsk: PendingAsk | null;
  /** Raise a request to ask about `target` (turns explain mode off). */
  askAboutTarget: (target: TutorTargetRef) => void;
  /** Clear the pending ask once the panel has handled it. */
  consumePendingAsk: () => void;
  /** A step-by-step explanation being written out on the board overlay. */
  activeSketch: SketchState | null;
  startSketch: (sketch: PlayableSketch) => void;
  /** Advance to the next step; stays on the final step (does not auto-close). */
  advanceSketchStep: () => void;
  goToSketchStep: (index: number) => void;
  endSketch: () => void;
}

const LessonInteractionContext = createContext<LessonInteractionValue | null>(
  null,
);

export function LessonInteractionProvider({ children }: { children: ReactNode }) {
  const [interjection, setInterjection] = useState<TutorInterjection | null>(
    null,
  );
  const [voiceActive, setVoiceActive] = useState(false);
  const [explainMode, setExplainMode] = useState(false);
  const [pendingAsk, setPendingAsk] = useState<PendingAsk | null>(null);
  const askNonceRef = useRef(0);

  const askAboutTarget = useCallback((target: TutorTargetRef) => {
    askNonceRef.current += 1;
    setPendingAsk({ target, nonce: askNonceRef.current });
    // One-shot: leave explain mode after a pick so normal interaction resumes.
    setExplainMode(false);
  }, []);

  const consumePendingAsk = useCallback(() => {
    setPendingAsk(null);
  }, []);

  const [activeSketch, setActiveSketch] = useState<SketchState | null>(null);

  const startSketch = useCallback((sketch: PlayableSketch) => {
    if (sketch.board.steps.length === 0) return;
    setActiveSketch({ sketch, activeIndex: 0 });
  }, []);

  const advanceSketchStep = useCallback(() => {
    setActiveSketch((current) => {
      if (!current) return current;
      const next = current.activeIndex + 1;
      // Stop on the final step so the learner can read the finished board;
      // they close it themselves.
      if (next >= current.sketch.board.steps.length) return current;
      return { ...current, activeIndex: next };
    });
  }, []);

  const goToSketchStep = useCallback((index: number) => {
    setActiveSketch((current) => {
      if (!current) return current;
      const clamped = Math.max(
        0,
        Math.min(current.sketch.board.steps.length - 1, index),
      );
      if (clamped === current.activeIndex) return current;
      return { ...current, activeIndex: clamped };
    });
  }, []);

  const endSketch = useCallback(() => setActiveSketch(null), []);

  const startInterjection = useCallback(
    (args: { messageId: string; pageNumber: number; points: TutorPoint[] }) => {
      if (args.points.length === 0) return;
      setInterjection({
        messageId: args.messageId,
        pageNumber: args.pageNumber,
        points: args.points,
        activeIndex: 0,
      });
    },
    [],
  );

  const goToPoint = useCallback((index: number) => {
    setInterjection((current) => {
      if (!current) return current;
      const clamped = Math.max(0, Math.min(current.points.length - 1, index));
      if (clamped === current.activeIndex) return current;
      return { ...current, activeIndex: clamped };
    });
  }, []);

  const advancePoint = useCallback(() => {
    setInterjection((current) => {
      if (!current) return current;
      const next = current.activeIndex + 1;
      // Past the last point → end the walkthrough.
      if (next >= current.points.length) return null;
      return { ...current, activeIndex: next };
    });
  }, []);

  const endInterjection = useCallback(() => {
    setInterjection(null);
  }, []);

  const value = useMemo<LessonInteractionValue>(
    () => ({
      interjection,
      startInterjection,
      goToPoint,
      advancePoint,
      endInterjection,
      voiceActive,
      setVoiceActive,
      explainMode,
      setExplainMode,
      pendingAsk,
      askAboutTarget,
      consumePendingAsk,
      activeSketch,
      startSketch,
      advanceSketchStep,
      goToSketchStep,
      endSketch,
    }),
    [
      interjection,
      startInterjection,
      goToPoint,
      advancePoint,
      endInterjection,
      voiceActive,
      explainMode,
      pendingAsk,
      askAboutTarget,
      consumePendingAsk,
      activeSketch,
      startSketch,
      advanceSketchStep,
      goToSketchStep,
      endSketch,
    ],
  );

  return (
    <LessonInteractionContext.Provider value={value}>
      {children}
    </LessonInteractionContext.Provider>
  );
}

export function useLessonInteraction(): LessonInteractionValue {
  const value = useContext(LessonInteractionContext);
  if (!value) {
    throw new Error(
      "useLessonInteraction must be used within a LessonInteractionProvider",
    );
  }
  return value;
}

// Page targets are keyed `p<pageNumber>_<kind>_<seq>` (see convex/pageTargets).
// The tutor's points only reference current-page targets, so the page they
// belong to can be read straight off the first target id.
export function pageNumberFromTargetKey(targetKey: string): number | null {
  const match = targetKey.match(/^p(\d+)_/);
  return match ? Number(match[1]) : null;
}
