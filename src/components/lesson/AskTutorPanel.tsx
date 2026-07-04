"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  Bot,
  Send,
  Loader2,
  MousePointerClick,
  Square,
  Mic,
  Sigma,
} from "lucide-react";
import { MarkdownMessage } from "./MarkdownMessage";
import { GENERATION_ENABLED } from "@/lib/demo";
import {
  useLessonInteraction,
  pageNumberFromTargetKey,
} from "./LessonInteractionContext";

export function AskTutorPanel({
  documentId,
  currentPageNumber,
}: {
  documentId: Id<"documents">;
  currentPageNumber: number;
}) {
  const [sessionId, setSessionId] = useState<Id<"chatSessions"> | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);

  const ensureSession = useMutation(api.chat.getOrCreateSession);
  const sendMessage = useAction(api.chatActions.sendMessage);
  const requestSketch = useAction(api.sketchActions.requestSketch);
  const {
    interjection,
    startInterjection,
    endInterjection,
    setVoiceActive,
    pendingAsk,
    consumePendingAsk,
    startSketch,
  } = useLessonInteraction();
  const messages = useQuery(
    api.chat.listMessages,
    sessionId ? { sessionId } : "skip",
  );

  useEffect(() => {
    void ensureSession({ documentId }).then((id) => {
      setSessionId(id as Id<"chatSessions">);
    });
  }, [documentId, ensureSession]);

  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 999999 });
  }, [messages?.length]);

  const sendQuestion = useCallback(
    async (question: string, focusedTargetKey?: string) => {
      if (!sessionId) {
        setVoiceActive(false);
        return;
      }
      setText("");
      setSending(true);
      try {
        await sendMessage({
          sessionId,
          documentId,
          currentPageNumber,
          question,
          focusedTargetKey,
        });
      } finally {
        setSending(false);
      }
    },
    [sessionId, documentId, currentPageNumber, sendMessage, setVoiceActive],
  );

  const handleSend = async () => {
    if (!sessionId || !text.trim() || sending) return;
    await sendQuestion(text.trim());
  };

  // ---- Work it out on the board (teaching sketch) ----
  const [requestingSketch, setRequestingSketch] = useState(false);
  const handleWorkItOut = async () => {
    const question = text.trim();
    if (!question || !sessionId || sending || requestingSketch) return;
    setRequestingSketch(true);
    setVoiceActive(true); // pause the lesson while we work it out
    try {
      const sketch = await requestSketch({
        documentId,
        currentPageNumber,
        question,
      });
      if (sketch && sketch.board.steps.length > 0) {
        setText("");
        startSketch(sketch); // the board now holds the floor
      }
    } catch {
      /* surfaced as no-op; floor is released below */
    } finally {
      setRequestingSketch(false);
      setVoiceActive(false);
    }
  };

  // ---- Voice input (Feature 2) ----
  const [listening, setListening] = useState(false);
  const [speechSupported, setSpeechSupported] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const pendingVoiceAskRef = useRef(false);
  const autoStartInitializedRef = useRef(false);
  const lastSeenAssistantIdRef = useRef<string | null>(null);

  useEffect(() => {
    // Defer out of the synchronous effect pass (lint: no setState in effect)
    // and keep SSR output stable — the mic appears after mount on supported
    // browsers.
    const id = window.setTimeout(
      () => setSpeechSupported(getSpeechRecognitionCtor() !== null),
      0,
    );
    return () => window.clearTimeout(id);
  }, []);

  const startListening = () => {
    const Recognition = getSpeechRecognitionCtor();
    if (!Recognition || !sessionId || sending || listening) return;
    const recognition = new Recognition();
    recognition.lang = "en-US";
    recognition.interimResults = true;
    recognition.continuous = false;
    let finalTranscript = "";
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        const chunk = result[0]?.transcript ?? "";
        if (result.isFinal) finalTranscript += chunk;
        else interim += chunk;
      }
      setText((finalTranscript + interim).trim());
    };
    recognition.onerror = () => {
      /* surfaced via onend */
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setListening(false);
      const question = finalTranscript.trim();
      if (question) {
        // Flag so the answer auto-plays as a spoken walkthrough.
        pendingVoiceAskRef.current = true;
        void sendQuestion(question);
      } else {
        // Nothing was said — hand the floor back to the lesson.
        setVoiceActive(false);
      }
    };
    recognitionRef.current = recognition;
    setText("");
    setListening(true);
    setVoiceActive(true);
    recognition.start();
  };

  const handleMicToggle = () => {
    if (listening) recognitionRef.current?.stop();
    else startListening();
  };

  // For a voice question, auto-play the spoken + pointed walkthrough as soon as
  // the answer lands (Clicky-style). Typed questions keep the opt-in button.
  useEffect(() => {
    if (!messages) return;
    const last = messages.filter((m) => m.role === "assistant").at(-1);
    if (!autoStartInitializedRef.current) {
      // Don't replay history on first load.
      autoStartInitializedRef.current = true;
      lastSeenAssistantIdRef.current = last ? String(last._id) : null;
      return;
    }
    if (!last) return;
    const id = String(last._id);
    if (id === lastSeenAssistantIdRef.current) return;
    lastSeenAssistantIdRef.current = id;

    if (!pendingVoiceAskRef.current) return;
    pendingVoiceAskRef.current = false;

    const points = last.pointingSequence ?? [];
    const pageNumber =
      points.length > 0 ? pageNumberFromTargetKey(points[0].targetId) : null;
    if (points.length > 0 && pageNumber === currentPageNumber) {
      // The walkthrough takes over the floor from here.
      startInterjection({ messageId: id, pageNumber, points });
    }
    // Either way, release the listening/processing floor.
    setVoiceActive(false);
  }, [messages, currentPageNumber, startInterjection, setVoiceActive]);

  // ---- Click-to-ask about a region (Feature 3) ----
  const processedAskNonceRef = useRef(0);
  useEffect(() => {
    if (!pendingAsk || pendingAsk.nonce === processedAskNonceRef.current) return;
    processedAskNonceRef.current = pendingAsk.nonce;
    const target = pendingAsk.target;
    // Defer state updates out of the synchronous effect pass (lint rule).
    const id = window.setTimeout(() => {
      consumePendingAsk();
      const question = `Explain this: "${target.label}"`;
      setText(question);
      if (!sessionId || sending) return; // leave it pre-seeded to send manually
      // Behave like a voice ask: pause the lesson, send with the clicked region
      // as focus, and auto-play the spoken + pointed walkthrough.
      pendingVoiceAskRef.current = true;
      setVoiceActive(true);
      void sendQuestion(question, target.targetKey);
    }, 0);
    return () => window.clearTimeout(id);
  }, [
    pendingAsk,
    sessionId,
    sending,
    consumePendingAsk,
    setVoiceActive,
    sendQuestion,
  ]);

  // Stop listening and release the floor if the panel unmounts (e.g. tab switch).
  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      setVoiceActive(false);
    };
  }, [setVoiceActive]);

  const messageList = messages ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 text-xs"
      >
        {messageList.length === 0 && !sending && (
          <div className="grid h-full place-items-center rounded-md border border-dashed border-slate-200 bg-white/60 p-4 text-center text-slate-500">
            <div>
              <Bot className="mx-auto h-5 w-5 text-slate-400" />
              <p className="mt-2 text-xs">
                {GENERATION_ENABLED
                  ? "Ask anything about this document."
                  : "The AI tutor is off in this demo."}
              </p>
              <p className="mt-1 text-[10px] text-slate-400">
                {GENERATION_ENABLED
                  ? "Replies cite the page numbers they came from."
                  : "Explore the generated lesson and simulations."}
              </p>
            </div>
          </div>
        )}
        {messageList.map((m) => {
          // The model is asked to end its reply with a "Sources: pN, pM"
          // line. We render that as its own chip below, so strip it from the
          // markdown body to avoid showing the same info twice.
          const renderedContent =
            m.role === "assistant"
              ? m.content.replace(/\n?\s*Sources?:\s*[^\n]+\s*$/i, "").trim()
              : m.content;
          return (
            <div
              key={m._id}
              className={[
                "rounded-md p-2.5 leading-relaxed",
                m.role === "user"
                  ? "ml-4 bg-slate-950 text-white"
                  : "mr-4 border border-slate-200 bg-white text-slate-800",
              ].join(" ")}
            >
              {m.role === "assistant" ? (
                <MarkdownMessage content={renderedContent} variant="light" />
              ) : (
                <div className="whitespace-pre-wrap">{renderedContent}</div>
              )}
              {m.role === "assistant" && m.sourcePages.length > 0 && (
                <div className="mt-1.5 text-[10px] font-medium text-slate-500">
                  Sources: {m.sourcePages.map((p) => `p${p}`).join(", ")}
                </div>
              )}
              {m.role === "assistant" && (
                <PointingControl
                  messageId={String(m._id)}
                  points={m.pointingSequence ?? []}
                  currentPageNumber={currentPageNumber}
                  isActive={interjection?.messageId === String(m._id)}
                  onStart={startInterjection}
                  onStop={endInterjection}
                />
              )}
            </div>
          );
        })}
        {sending && (
          <div className="mr-4 flex items-center gap-2 rounded-md border border-slate-200 bg-white p-2.5 text-slate-500">
            <Loader2 className="h-3 w-3 animate-spin" /> Thinking...
          </div>
        )}
      </div>

      {GENERATION_ENABLED ? (
      <div className="mt-3 shrink-0">
        <div
          className={[
            "group flex items-center gap-1 rounded-full border bg-white px-3 py-1 shadow-sm",
            "transition-shadow",
            "focus-within:border-slate-400 focus-within:shadow-md",
            !sessionId || sending
              ? "border-slate-200 opacity-90"
              : "border-slate-200 hover:border-slate-300",
          ].join(" ")}
        >
          <button
            type="button"
            onClick={() => void handleWorkItOut()}
            disabled={!text.trim() || !sessionId || sending || requestingSketch}
            aria-label="Work it out on the board"
            title="Work it out on the board (step-by-step)"
            className={[
              "grid h-8 w-8 shrink-0 place-items-center rounded-full transition-colors",
              "text-slate-500 hover:bg-slate-100 hover:text-slate-900",
              "disabled:cursor-not-allowed disabled:opacity-50",
            ].join(" ")}
          >
            {requestingSketch ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sigma className="h-3.5 w-3.5" />
            )}
          </button>
          {speechSupported && (
            <button
              type="button"
              onClick={handleMicToggle}
              disabled={!sessionId || sending}
              aria-label={listening ? "Stop listening" : "Ask by voice"}
              title={listening ? "Stop listening" : "Ask by voice"}
              className={[
                "grid h-8 w-8 shrink-0 place-items-center rounded-full transition-colors",
                listening
                  ? "animate-pulse bg-red-500 text-white shadow-sm"
                  : "text-slate-500 hover:bg-slate-100 hover:text-slate-900",
                "disabled:cursor-not-allowed disabled:opacity-50",
              ].join(" ")}
            >
              <Mic className="h-3.5 w-3.5" />
            </button>
          )}
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              listening ? "Listening…" : "Ask anything about the document..."
            }
            disabled={!sessionId || sending}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            // Force the colour scheme even when the OS is in dark mode so the
            // typed text is always readable on the white pill.
            style={{ colorScheme: "light" }}
            className={[
              "h-9 min-w-0 flex-1 bg-transparent px-1 text-sm",
              "text-slate-900 placeholder:text-slate-400",
              "focus:outline-none disabled:cursor-not-allowed disabled:text-slate-500",
            ].join(" ")}
            aria-label="Ask the AI tutor"
          />
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={!text.trim() || !sessionId || sending}
            aria-label="Send"
            title="Send (Enter)"
            className={[
              "grid h-8 w-8 shrink-0 place-items-center rounded-full transition-colors",
              "bg-slate-950 text-white shadow-sm hover:bg-slate-800",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/40",
              "disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-white/80 disabled:shadow-none",
            ].join(" ")}
          >
            {sending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>
      ) : (
        <div className="mt-3 shrink-0 rounded-full border border-slate-200 bg-slate-50 px-4 py-2.5 text-center text-xs text-slate-500">
          The AI tutor is turned off in this demo — explore the generated lesson.
        </div>
      )}
    </div>
  );
}

type TutorPoint = { targetId: string; say: string };

// The "Show me on the page" affordance under a tutor answer. Renders only when
// the answer carries a pointing walkthrough. If those points live on a
// different page than the one on screen, it explains where to find them
// instead of pointing into the void.
function PointingControl({
  messageId,
  points,
  currentPageNumber,
  isActive,
  onStart,
  onStop,
}: {
  messageId: string;
  points: TutorPoint[];
  currentPageNumber: number;
  isActive: boolean;
  onStart: (args: {
    messageId: string;
    pageNumber: number;
    points: TutorPoint[];
  }) => void;
  onStop: () => void;
}) {
  if (points.length === 0) return null;
  const pageNumber = pageNumberFromTargetKey(points[0].targetId);
  if (pageNumber === null) return null;

  if (isActive) {
    return (
      <button
        type="button"
        onClick={onStop}
        className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-teal-300 bg-teal-50 px-2.5 py-1 text-[11px] font-medium text-teal-800 transition-colors hover:bg-teal-100"
      >
        <Square className="h-3 w-3" /> Stop pointing
      </button>
    );
  }

  if (pageNumber !== currentPageNumber) {
    return (
      <div className="mt-2 text-[10px] text-slate-400">
        Points to regions on page {pageNumber} — open that page to see them.
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onStart({ messageId, pageNumber, points })}
      title="Point this out on the page"
      className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 shadow-sm transition-colors hover:border-slate-400 hover:bg-slate-50"
    >
      <MousePointerClick className="h-3 w-3" /> Show me on the page
      <span className="text-slate-400">· {points.length}</span>
    </button>
  );
}

// ---- Browser SpeechRecognition (Web Speech API) ----
// Minimal typings so we can use it without `any` and without a polyfill. It's
// Chrome/Edge-only today; unsupported browsers simply don't show the mic.
interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}
interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike;
}
interface SpeechRecognitionEventLike {
  readonly results: SpeechRecognitionResultListLike;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
