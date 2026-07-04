"use client";

import type { TimedOverlay } from "../../../convex/aiSchemas";

// ---------------------------------------------------------------------
// Types shared with the data layer (mirrors backend sceneActions row).
// ---------------------------------------------------------------------

export type SceneActionType =
  | "speech"
  | "spotlight"
  | "laser"
  | "highlight"
  | "circle"
  | "arrow"
  | "callout"
  | "zoom"
  | "quiz_gate"
  | "visualization_set"
  | "visualization_reveal"
  | "visualization_focus"
  | "visualization_clear"
  | "whiteboard_open"
  | "whiteboard_draw_text"
  | "whiteboard_draw_latex"
  | "whiteboard_draw_shape"
  | "whiteboard_draw_line"
  | "whiteboard_draw_chart"
  | "whiteboard_draw_table"
  | "whiteboard_draw_code"
  | "whiteboard_edit_code"
  | "whiteboard_clear"
  | "whiteboard_close"
  | "widget_highlight"
  | "widget_set_state"
  | "widget_annotation"
  | "widget_reveal";

export interface SceneActionRecord {
  _id: string;
  order: number;
  actionId: string;
  actionType: SceneActionType;
  targetKey: string | null;
  targetKeys: string[];
  text: string | null;
  audioUrl: string | null;
  audioScope: "none" | "page_audio" | "speech_action" | null;
  duration: number | null;
  start: number | null;
  end: number | null;
  source: "ai" | "derived_overlay" | "fallback" | "manual";
  validated: boolean;
  action: Record<string, unknown>;
}

export type EngineStatus =
  | "idle"
  | "playing"
  | "paused"
  | "waiting_for_quiz"
  | "waiting_for_widget"
  | "complete";

export interface WhiteboardElement {
  id: string;
  kind:
    | "text"
    | "latex"
    | "shape"
    | "line"
    | "chart"
    | "table"
    | "code";
  params: Record<string, unknown>;
}

export interface WhiteboardState {
  open: boolean;
  elements: WhiteboardElement[];
}

export interface VisualizationElement {
  id: string;
  label: string;
  description: string;
  group?: string;
}

export interface VisualizationConnection {
  from: string;
  to: string;
  label?: string;
}

export interface VisualizationStep {
  id: string;
  title: string;
  narration: string;
  elementIds: string[];
}

export interface VisualizationConfig {
  kind: "flow" | "comparison" | "steps" | "concept_map";
  title: string;
  summary: string;
  elements: VisualizationElement[];
  connections: VisualizationConnection[];
  steps: VisualizationStep[];
}

export interface VisualizationState {
  config: VisualizationConfig | null;
  visibleElementIds: string[];
  focusedElementIds: string[];
  activeStepId: string | null;
}

export interface WidgetMessage {
  channel: "widget";
  action: "widget_set_state" | "widget_highlight" | "widget_reveal" | "widget_annotation";
  selector?: string;
  text?: string;
  payload?: Record<string, unknown>;
}

export interface EngineSnapshot {
  status: EngineStatus;
  currentActionOrder: number | null;
  currentSpeechActionId: string | null;
  currentSpeechText: string | null;
  overlays: TimedOverlay[];
  whiteboard: WhiteboardState;
  visualization: VisualizationState;
  pendingQuizId: string | null;
  pendingWidgetActionId: string | null;
  playbackRate: number;
  // Index of the current speech action in the chronological speech list.
  speechIndex: number;
  speechCount: number;
}

export interface EngineEvents {
  /** Called whenever any UI-relevant state changes. */
  onSnapshot: (snapshot: EngineSnapshot) => void;
  /**
   * Called when the engine wants to play a piece of audio for a speech action.
   *
   * For per-action TTS, `audioStartSeconds` and `audioEndSeconds` are 0 and
   * the duration. For shared page-level audio (legacy), they slice into the
   * larger file. The host should `seek` to start before play and `stop` at
   * `end`.
   */
  playAudio: (args: {
    audioUrl: string;
    actionId: string;
    audioStartSeconds: number;
    audioEndSeconds: number;
    rate: number;
  }) => Promise<void>;
  /** Called when the engine wants to stop the current audio. */
  stopAudio: () => void;
  /** Called when the engine needs to post a message to the widget iframe. */
  postWidgetMessage: (message: WidgetMessage) => void;
  /** Called when required narration or media cannot play. */
  onError?: (message: string) => void;
  /** Called when the scene playback is complete. */
  onComplete: () => void;
  /** Called when the engine wants the host to advance to the next scene. */
  onAdvanceScene?: () => void;
}

const VISUAL_ACTION_TYPES = new Set<SceneActionType>([
  "spotlight",
  "laser",
  "highlight",
  "circle",
  "arrow",
  "callout",
  "zoom",
]);

const WHITEBOARD_DRAW_TYPES = new Set<SceneActionType>([
  "whiteboard_draw_text",
  "whiteboard_draw_latex",
  "whiteboard_draw_shape",
  "whiteboard_draw_line",
  "whiteboard_draw_chart",
  "whiteboard_draw_table",
  "whiteboard_draw_code",
  "whiteboard_edit_code",
]);

const WIDGET_ACTION_TYPES = new Set<SceneActionType>([
  "widget_highlight",
  "widget_set_state",
  "widget_annotation",
  "widget_reveal",
]);

// Brief silence before each spoken beat (scaled by playback speed). Gives the
// just-drawn highlight a moment to land before the voice starts ("point, then
// talk") and keeps beats from running together. Per-action audio means each
// beat is its own clip, so this pause is the only thing separating them.
const INTER_BEAT_PAUSE_MS = 350;

// ---------------------------------------------------------------------
// ActionEngine: state machine that drives scene playback.
//
// The engine runs over an ordered list of SceneActionRecord and walks them
// forward one at a time. Visual actions are fire-and-continue. Speech actions
// block on audio playback. Quiz gates and widget interactions block until the
// host signals completion via continue().
// ---------------------------------------------------------------------
export class ActionEngine {
  private actions: SceneActionRecord[];
  private events: EngineEvents;
  private status: EngineStatus = "idle";
  private cursor = 0; // Index of the next action to execute.
  private playbackRate = 1;
  private currentSpeechActionId: string | null = null;
  private currentSpeechText: string | null = null;
  private activeOverlays = new Map<string, TimedOverlay>();
  private whiteboard: WhiteboardState = { open: false, elements: [] };
  private visualization: VisualizationState = emptyVisualizationState();
  private pendingQuizId: string | null = null;
  private pendingWidgetActionId: string | null = null;
  private destroyed = false;
  // When non-null, the next speech action to execute will start its audio at
  // this absolute offset (seconds) into the audio file, instead of the
  // action's stored `audioStart`. Used for within-chapter seeks. Cleared as
  // soon as it's consumed.
  private pendingAudioStartOverride: number | null = null;
  // When true, the next speech action skips its inter-beat pause. Set on
  // resume and seek so playback restarts immediately rather than after a gap.
  private suppressNextInterBeatPause = false;

  constructor(actions: SceneActionRecord[], events: EngineEvents) {
    this.actions = [...actions].sort((a, b) => a.order - b.order);
    this.events = events;
  }

  destroy(): void {
    this.destroyed = true;
    this.events.stopAudio();
  }

  getStatus(): EngineStatus {
    return this.status;
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate = rate;
    this.emit();
  }

  async play(): Promise<void> {
    if (this.destroyed) return;
    if (this.status === "complete") {
      this.cursor = 0;
      this.activeOverlays.clear();
      this.whiteboard = { open: false, elements: [] };
      this.visualization = emptyVisualizationState();
    }
    this.status = "playing";
    this.emit();
    await this.tick();
  }

  pause(): void {
    if (this.status !== "playing") return;
    this.status = "paused";
    this.events.stopAudio();
    this.emit();
  }

  async resume(): Promise<void> {
    if (this.status !== "paused") return;
    this.suppressNextInterBeatPause = true;
    await this.play();
  }

  /** Step the engine forward when a host-side wait completes. */
  async continueAfterWait(): Promise<void> {
    if (this.status === "waiting_for_quiz") {
      this.pendingQuizId = null;
      this.status = "playing";
      this.cursor += 1;
      this.emit();
      await this.tick();
      return;
    }
    if (this.status === "waiting_for_widget") {
      this.pendingWidgetActionId = null;
      this.status = "playing";
      this.cursor += 1;
      this.emit();
      await this.tick();
      return;
    }
  }

  /** Notified by the host when the currently playing speech audio ends. */
  async notifySpeechEnded(): Promise<void> {
    if (this.status !== "playing") return;
    this.currentSpeechActionId = null;
    this.currentSpeechText = null;
    this.activeOverlays.clear();
    this.cursor += 1;
    this.emit();
    await this.tick();
  }

  /** Notified by the host when audio fails to play. */
  async notifySpeechFailed(message = "Audio playback failed."): Promise<void> {
    this.status = "paused";
    this.events.stopAudio();
    this.events.onError?.(message);
    this.emit();
  }

  /**
   * Jump to a given action order (1-based by user expectation, 0-based here).
   * Clears whiteboard + overlays and replays whiteboard draw actions up to
   * the new cursor so the scene state stays consistent.
   */
  async seekToAction(targetOrder: number): Promise<void> {
    const targetIndex = Math.max(
      0,
      Math.min(this.actions.length - 1, targetOrder),
    );
    this.events.stopAudio();
    this.activeOverlays.clear();
    this.whiteboard = { open: false, elements: [] };
    this.visualization = emptyVisualizationState();
    this.currentSpeechActionId = null;
    this.currentSpeechText = null;
    this.pendingQuizId = null;
    this.pendingWidgetActionId = null;

    // Walk every action up to the seek target, simulating the same lifecycle
    // that normal playback follows. The crucial bit: each time a speech
    // action ends, the visual overlays attached to it must clear — otherwise
    // a spotlight from bullet 1 keeps showing while bullet 2's spotlight is
    // already drawn, which is exactly the inconsistency users report when
    // they scrub mid-page. Whiteboard and visualization state stay cumulative
    // (those don't clear on speech end during live playback).
    for (let i = 0; i < targetIndex; i++) {
      const action = this.actions[i];
      if (action.actionType === "speech") {
        this.activeOverlays.clear();
        continue;
      }
      this.applyWhiteboardOrOverlayInline(action);
    }

    this.cursor = targetIndex;
    // A seek should resume audio immediately, not after an inter-beat pause.
    this.suppressNextInterBeatPause = true;
    this.status = "playing";
    this.emit();
    await this.tick();
  }

  /**
   * Seek to a cumulative time within this scene's narration timeline. Finds
   * the speech action whose [start, end] window covers `timeSec` and starts
   * playback partway through it (the audio file offset is adjusted so the
   * speaker resumes at exactly that moment, not from the segment's start).
   * Non-speech actions accumulate zero duration in the timeline so they're
   * naturally skipped over.
   */
  async seekToCumulativeTime(timeSec: number): Promise<void> {
    if (this.actions.length === 0) return;
    const target = Math.max(0, timeSec);

    let cursor = 0;
    let speechIndex = -1;
    let localOffset = 0;
    for (let i = 0; i < this.actions.length; i++) {
      const action = this.actions[i];
      if (action.actionType !== "speech") continue;
      const duration =
        typeof action.duration === "number" && action.duration > 0
          ? action.duration
          : Math.max(
              1.2,
              ((action.text ?? "").split(/\s+/).length ?? 6) / 3,
            );
      const segStart = cursor;
      const segEnd = cursor + duration;
      if (target <= segEnd || speechIndex === -1) {
        speechIndex = i;
        localOffset = Math.max(0, Math.min(duration, target - segStart));
        if (target <= segEnd) break;
      }
      cursor = segEnd;
    }

    if (speechIndex === -1) {
      await this.seekToAction(0);
      return;
    }
    // Translate the within-segment offset into an absolute audio file offset
    // that executeSpeechAction will use on the next play.
    const action = this.actions[speechIndex];
    const baseAudioStart = readNumber(action.action.audioStart, 0) ?? 0;
    this.pendingAudioStartOverride = baseAudioStart + localOffset;
    await this.seekToAction(speechIndex);
  }

  /** Jump to the next speech action without running visuals between them. */
  async skipToNextSpeech(): Promise<void> {
    for (let i = this.cursor + 1; i < this.actions.length; i++) {
      if (this.actions[i].actionType === "speech") {
        await this.seekToAction(i);
        return;
      }
    }
    this.status = "complete";
    this.emit();
    this.events.onComplete();
  }

  async restart(): Promise<void> {
    await this.seekToAction(0);
  }

  private async tick(): Promise<void> {
    while (this.status === "playing" && this.cursor < this.actions.length) {
      const action = this.actions[this.cursor];
      const advance = await this.executeAction(action);
      if (!advance) return;
      this.cursor += 1;
      this.emit();
    }
    if (this.cursor >= this.actions.length && this.status === "playing") {
      this.status = "complete";
      this.emit();
      this.events.onComplete();
    }
  }

  // Returns true if the engine should automatically advance to the next
  // action. Returns false if the engine is blocking on something
  // asynchronous (audio playback, quiz answer, widget interaction).
  private async executeAction(action: SceneActionRecord): Promise<boolean> {
    switch (action.actionType) {
      case "speech":
        return await this.executeSpeechAction(action);
      case "quiz_gate":
        this.pendingQuizId = readString(action.action.quizId);
        this.status = "waiting_for_quiz";
        this.emit();
        return false;
      case "visualization_set":
        this.applyVisualizationSet(action);
        return true;
      case "visualization_reveal":
        this.applyVisualizationReveal(action);
        return true;
      case "visualization_focus":
        this.applyVisualizationFocus(action);
        return true;
      case "visualization_clear":
        this.visualization = {
          ...this.visualization,
          focusedElementIds: [],
          activeStepId: null,
        };
        this.emit();
        return true;
      case "whiteboard_open":
        this.whiteboard = { ...this.whiteboard, open: true };
        return true;
      case "whiteboard_clear":
        this.whiteboard = { open: this.whiteboard.open, elements: [] };
        return true;
      case "whiteboard_close":
        this.whiteboard = { open: false, elements: this.whiteboard.elements };
        return true;
      case "whiteboard_draw_text":
      case "whiteboard_draw_latex":
      case "whiteboard_draw_shape":
      case "whiteboard_draw_line":
      case "whiteboard_draw_chart":
      case "whiteboard_draw_table":
      case "whiteboard_draw_code":
      case "whiteboard_edit_code":
        this.applyWhiteboardDraw(action);
        return true;
      case "widget_set_state":
      case "widget_highlight":
      case "widget_reveal":
      case "widget_annotation":
        this.dispatchWidgetMessage(action);
        return true;
      default:
        if (VISUAL_ACTION_TYPES.has(action.actionType)) {
          this.applyVisualOverlay(action);
          return true;
        }
        return true;
    }
  }

  private async executeSpeechAction(action: SceneActionRecord): Promise<boolean> {
    // Focus the page on exactly what this beat narrates before the voice
    // starts: drop highlights that aren't about this speech's targets and
    // spotlight its primary target. Keeps the focus relevant to the words and
    // stops a stale spotlight/zoom from sitting on the wrong region.
    this.focusOverlaysForSpeech(action);
    this.emit();

    // Pause briefly before the voice starts (see INTER_BEAT_PAUSE_MS). The
    // beat's visual was drawn on the previous tick, so this is "point, then
    // talk". Skipped on the first action and on resume/seek (immediate audio).
    const skipPause =
      this.suppressNextInterBeatPause ||
      this.cursor === 0 ||
      this.pendingAudioStartOverride !== null;
    this.suppressNextInterBeatPause = false;
    if (!skipPause) {
      const stillPlaying = await this.waitInterBeat();
      if (!stillPlaying) return false;
    }

    this.currentSpeechActionId = action.actionId;
    this.currentSpeechText = action.text ?? null;
    this.emit();

    if (action.audioUrl) {
      try {
        // Determine start/end offsets into the audio file. The action JSON
        // may carry audioStart/audioEnd (for per-action TTS this is 0..duration,
        // for legacy shared page audio this slices into the file).
        const baseAudioStart = readNumber(action.action.audioStart, 0) ?? 0;
        const audioEnd =
          readNumber(action.action.audioEnd, null) ??
          baseAudioStart + (action.duration ?? 0);
        // If a within-action seek was requested for this scene (e.g. user
        // dragged the scrubber to the middle of this chapter), honour it
        // by starting the audio at that absolute offset. Clamp into the
        // current segment's window so we never play someone else's audio.
        let audioStart = baseAudioStart;
        if (this.pendingAudioStartOverride !== null) {
          audioStart = Math.max(
            baseAudioStart,
            Math.min(audioEnd - 0.05, this.pendingAudioStartOverride),
          );
          this.pendingAudioStartOverride = null;
        }
        await this.events.playAudio({
          audioUrl: action.audioUrl,
          actionId: action.actionId,
          audioStartSeconds: audioStart,
          audioEndSeconds: audioEnd,
          rate: this.playbackRate,
        });
        // playAudio resolves immediately; the host calls notifySpeechEnded()
        // later when the audio actually finishes. So we yield here.
        return false;
      } catch (err) {
        this.status = "paused";
        this.events.stopAudio();
        this.events.onError?.(
          `Audio playback failed for ${action.actionId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        this.emit();
        return false;
        // Audio failed --- fall through and treat as advance-now.
      }
    }
    // Speech actions require generated audio. Do not silently estimate timing.
    this.status = "paused";
    this.events.onError?.(
      `Narration audio is missing for ${action.actionId}. Regenerate this lesson scene.`,
    );
    this.emit();
    return false;
  }

  // Keep the on-page focus tied to the narration. Any overlay whose target
  // isn't one this beat talks about is dropped, and the beat's primary target
  // is guaranteed a spotlight. Explicit emphasis (circle/laser/zoom) on a
  // target the beat *does* discuss is kept.
  private focusOverlaysForSpeech(action: SceneActionRecord): void {
    const targets = action.targetKeys ?? [];
    if (targets.length === 0) return;
    const inSpeech = new Set(targets);

    for (const [key, overlay] of Array.from(this.activeOverlays.entries())) {
      const target = overlay.targetBlockKeys?.[0];
      if (!target || !inSpeech.has(target)) this.activeOverlays.delete(key);
    }

    const primary = targets[0];
    const overlayKey = `spotlight_${primary}`;
    if (!this.activeOverlays.has(overlayKey)) {
      this.activeOverlays.set(overlayKey, {
        id: `ov_focus_${action.actionId}`,
        overlayType: "spotlight",
        start: 0,
        end: 1e9,
        targetBlockKeys: [primary],
      });
    }
  }

  // Wait the inter-beat pause, scaled by playback speed. Resolves true if the
  // engine is still playing afterwards; false if it was paused or destroyed
  // mid-pause, in which case the caller must not start audio.
  private waitInterBeat(): Promise<boolean> {
    const ms = INTER_BEAT_PAUSE_MS / Math.max(0.25, this.playbackRate);
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve(!this.destroyed && this.status === "playing");
      }, ms);
    });
  }

  private applyVisualOverlay(action: SceneActionRecord): void {
    const overlay = overlayFromAction(action);
    if (!overlay) return;
    // Replace any existing overlay with the same type+target so we don't
    // pile up duplicates while the same target is being explained.
    const overlayKey = `${overlay.overlayType}_${overlay.targetBlockKeys?.[0] ?? "noTarget"}`;
    for (const existingKey of Array.from(this.activeOverlays.keys())) {
      if (existingKey.startsWith(`${overlay.overlayType}_`)) {
        this.activeOverlays.delete(existingKey);
      }
    }
    this.activeOverlays.set(overlayKey, overlay);
    this.emit();
  }

  private applyWhiteboardDraw(action: SceneActionRecord): void {
    const kind = whiteboardKindFromActionType(action.actionType);
    if (!kind) return;
    const params = (action.action?.params as Record<string, unknown>) ?? {};
    this.whiteboard = {
      open: true,
      elements: [
        ...this.whiteboard.elements,
        { id: action.actionId, kind, params },
      ],
    };
    this.emit();
  }

  private applyVisualizationSet(action: SceneActionRecord): void {
    const config = readVisualizationConfig(action.action.config);
    if (!config) {
      this.events.onError?.(
        `Visualization config is invalid for ${action.actionId}. Regenerate this lesson scene.`,
      );
      return;
    }
    this.visualization = {
      config,
      visibleElementIds: config.elements.map((element) => element.id),
      focusedElementIds: [],
      activeStepId: null,
    };
    this.emit();
  }

  private applyVisualizationReveal(action: SceneActionRecord): void {
    if (!this.visualization.config) return;
    const requested = readStringArray(action.action.elementIds);
    const elementIds =
      requested.length > 0
        ? requested
        : this.visualization.config.elements.map((element) => element.id);
    this.visualization = {
      ...this.visualization,
      visibleElementIds: mergeUnique(
        this.visualization.visibleElementIds,
        elementIds,
      ),
    };
    this.emit();
  }

  private applyVisualizationFocus(action: SceneActionRecord): void {
    const elementIds = readStringArray(action.action.elementIds);
    this.visualization = {
      ...this.visualization,
      visibleElementIds: mergeUnique(
        this.visualization.visibleElementIds,
        elementIds,
      ),
      focusedElementIds: elementIds,
      activeStepId: readString(action.action.stepId),
    };
    this.emit();
  }

  /**
   * For seek replays: apply whiteboard / overlay actions inline without
   * triggering audio side-effects.
   */
  private applyWhiteboardOrOverlayInline(action: SceneActionRecord): void {
    if (action.actionType === "whiteboard_open") {
      this.whiteboard = { ...this.whiteboard, open: true };
      return;
    }
    if (action.actionType === "whiteboard_close") {
      this.whiteboard = { ...this.whiteboard, open: false };
      return;
    }
    if (action.actionType === "whiteboard_clear") {
      this.whiteboard = { ...this.whiteboard, elements: [] };
      return;
    }
    if (action.actionType === "visualization_set") {
      this.applyVisualizationSet(action);
      return;
    }
    if (action.actionType === "visualization_reveal") {
      this.applyVisualizationReveal(action);
      return;
    }
    if (action.actionType === "visualization_focus") {
      this.applyVisualizationFocus(action);
      return;
    }
    if (action.actionType === "visualization_clear") {
      this.visualization = {
        ...this.visualization,
        focusedElementIds: [],
        activeStepId: null,
      };
      return;
    }
    if (WHITEBOARD_DRAW_TYPES.has(action.actionType)) {
      this.applyWhiteboardDraw(action);
      return;
    }
    if (VISUAL_ACTION_TYPES.has(action.actionType)) {
      this.applyVisualOverlay(action);
    }
  }

  private dispatchWidgetMessage(action: SceneActionRecord): void {
    if (!WIDGET_ACTION_TYPES.has(action.actionType)) return;
    const selector =
      typeof action.action.selector === "string"
        ? action.action.selector
        : undefined;
    const text =
      typeof action.action.text === "string" ? action.action.text : undefined;
    const payload =
      action.action.payload && typeof action.action.payload === "object"
        ? (action.action.payload as Record<string, unknown>)
        : undefined;
    this.events.postWidgetMessage({
      channel: "widget",
      action: action.actionType as WidgetMessage["action"],
      selector,
      text,
      payload,
    });
  }

  private emit(): void {
    if (this.destroyed) return;
    const speechActions = this.actions.filter((a) => a.actionType === "speech");
    const speechIndex = speechActions.findIndex(
      (a) => a.actionId === this.currentSpeechActionId,
    );
    this.events.onSnapshot({
      status: this.status,
      currentActionOrder:
        this.cursor < this.actions.length ? this.actions[this.cursor].order : null,
      currentSpeechActionId: this.currentSpeechActionId,
      currentSpeechText: this.currentSpeechText,
      overlays: Array.from(this.activeOverlays.values()),
      whiteboard: this.whiteboard,
      visualization: this.visualization,
      pendingQuizId: this.pendingQuizId,
      pendingWidgetActionId: this.pendingWidgetActionId,
      playbackRate: this.playbackRate,
      speechIndex: speechIndex >= 0 ? speechIndex : -1,
      speechCount: speechActions.length,
    });
  }
}

function overlayFromAction(action: SceneActionRecord): TimedOverlay | null {
  if (!VISUAL_ACTION_TYPES.has(action.actionType)) return null;
  const overlayType = action.actionType as TimedOverlay["overlayType"];
  const targetKey =
    action.targetKey ??
    action.targetKeys?.[0] ??
    (typeof action.action.targetId === "string"
      ? (action.action.targetId as string)
      : typeof action.action.toTargetId === "string"
        ? (action.action.toTargetId as string)
        : null);
  if (!targetKey && overlayType !== "arrow") return null;

  if (overlayType === "arrow") {
    const fromTargetId =
      typeof action.action.fromTargetId === "string"
        ? (action.action.fromTargetId as string)
        : undefined;
    const toTargetId =
      typeof action.action.toTargetId === "string"
        ? (action.action.toTargetId as string)
        : targetKey ?? undefined;
    if (!toTargetId) return null;
    return {
      id: `ov_${action.actionId}`,
      overlayType: "arrow",
      start: 0,
      end: 1e9,
      targetBlockKeys: fromTargetId ? [fromTargetId, toTargetId] : [toTargetId],
    };
  }

  return {
    id: `ov_${action.actionId}`,
    overlayType,
    start: 0,
    end: 1e9,
    text: action.text ?? undefined,
    targetBlockKeys: targetKey ? [targetKey] : undefined,
  };
}

function whiteboardKindFromActionType(
  type: SceneActionType,
): WhiteboardElement["kind"] | null {
  switch (type) {
    case "whiteboard_draw_text":
      return "text";
    case "whiteboard_draw_latex":
      return "latex";
    case "whiteboard_draw_shape":
      return "shape";
    case "whiteboard_draw_line":
      return "line";
    case "whiteboard_draw_chart":
      return "chart";
    case "whiteboard_draw_table":
      return "table";
    case "whiteboard_draw_code":
    case "whiteboard_edit_code":
      return "code";
    default:
      return null;
  }
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readNumber(value: unknown, defaultValue: number | null): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return defaultValue;
}

// ---------------------------------------------------------------------
// Compatibility helpers retained for the transcript panel.
// ---------------------------------------------------------------------

export interface TranscriptSegment {
  id: string;
  text: string;
}

export interface SegmentTiming {
  segmentId: string;
  start: number;
  end: number;
}

export function buildSceneTranscript(
  actions: SceneActionRecord[],
): { segments: TranscriptSegment[]; timings: SegmentTiming[] } {
  const segments: TranscriptSegment[] = [];
  const timings: SegmentTiming[] = [];
  let cursor = 0;
  for (const action of actions) {
    if (action.actionType !== "speech" || !action.text) continue;
    const duration =
      typeof action.duration === "number" && action.duration > 0
        ? action.duration
        : Math.max(1.2, (action.text.split(/\s+/).length ?? 6) / 3);
    const id = action.actionId;
    segments.push({ id, text: action.text });
    timings.push({ segmentId: id, start: cursor, end: cursor + duration });
    cursor += duration;
  }
  return { segments, timings };
}

function emptyVisualizationState(): VisualizationState {
  return {
    config: null,
    visibleElementIds: [],
    focusedElementIds: [],
    activeStepId: null,
  };
}

export function readVisualizationConfig(value: unknown): VisualizationConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record.kind !== "flow" &&
    record.kind !== "comparison" &&
    record.kind !== "steps" &&
    record.kind !== "concept_map"
  ) {
    return null;
  }
  if (typeof record.title !== "string" || typeof record.summary !== "string") {
    return null;
  }
  if (!Array.isArray(record.elements) || !Array.isArray(record.steps)) {
    return null;
  }

  const elements = record.elements
    .map(readVisualizationElement)
    .filter((item): item is VisualizationElement => item !== null);
  const steps = record.steps
    .map(readVisualizationStep)
    .filter((item): item is VisualizationStep => item !== null);
  if (elements.length === 0 || steps.length === 0) return null;

  const connections = Array.isArray(record.connections)
    ? record.connections
        .map(readVisualizationConnection)
        .filter((item): item is VisualizationConnection => item !== null)
    : [];

  return {
    kind: record.kind,
    title: record.title,
    summary: record.summary,
    elements,
    connections,
    steps,
  };
}

function readVisualizationElement(value: unknown): VisualizationElement | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    typeof record.label !== "string" ||
    typeof record.description !== "string"
  ) {
    return null;
  }
  return {
    id: record.id,
    label: record.label,
    description: record.description,
    group: typeof record.group === "string" ? record.group : undefined,
  };
}

function readVisualizationConnection(
  value: unknown,
): VisualizationConnection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.from !== "string" || typeof record.to !== "string") {
    return null;
  }
  return {
    from: record.from,
    to: record.to,
    label: typeof record.label === "string" ? record.label : undefined,
  };
}

function readVisualizationStep(value: unknown): VisualizationStep | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    typeof record.title !== "string" ||
    typeof record.narration !== "string" ||
    !Array.isArray(record.elementIds)
  ) {
    return null;
  }
  return {
    id: record.id,
    title: record.title,
    narration: record.narration,
    elementIds: readStringArray(record.elementIds),
  };
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function mergeUnique(left: string[], right: string[]): string[] {
  return Array.from(new Set([...left, ...right]));
}
