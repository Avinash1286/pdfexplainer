"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAction, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { GENERATION_ENABLED } from "@/lib/demo";
import {
  Bot,
  CheckCircle2,
  HelpCircle,
  ListChecks,
  Loader2,
  Maximize2,
  Minimize2,
  Network,
  RotateCcw,
  Shapes,
  XCircle,
} from "lucide-react";
import { AskTutorPanel } from "./AskTutorPanel";
import { useLessonInteraction } from "./LessonInteractionContext";
import { InteractiveWidgetRenderer } from "./InteractiveWidgetRenderer";
import {
  readVisualizationConfig,
  type VisualizationConfig,
} from "./actionEngine";

type RightPanelTab = "ask" | "visualizations" | "quiz";

type RawQuiz = {
  _id: string;
  pageNumber: number | null;
  question: string;
  type: string;
  choices: unknown[];
  answer: string;
  explanation: string;
};

type PageSummary = {
  pageNumber: number;
  pageSummary: string;
  teachingGoal: string | null;
};

type LearningVisualization = {
  _id: string;
  type: string;
  title: string;
  objective: string;
  sourcePageNumbers: number[];
  config: unknown;
  widget: {
    _id: string;
    widgetType: string;
    title: string;
    summary: string | null;
    html: string;
  } | null;
};

export function LessonRightPanel({
  documentId,
  currentPageNumber,
}: {
  documentId: Id<"documents">;
  currentPageNumber: number;
}) {
  const [activeTab, setActiveTab] = useState<RightPanelTab>("ask");
  const data = useQuery(api.lesson.getLearningPanelData, { documentId });
  const { pendingAsk } = useLessonInteraction();

  // When the learner clicks a region on the page to ask about it, jump to the
  // Ask tab so they see the conversation. Deferred to satisfy the no-setState-
  // in-effect lint rule.
  useEffect(() => {
    if (!pendingAsk) return;
    const id = window.setTimeout(() => setActiveTab("ask"), 0);
    return () => window.clearTimeout(id);
  }, [pendingAsk]);

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden border-l border-slate-200 bg-white">
      <div
        className="grid shrink-0 grid-cols-3 border-b border-slate-200 bg-white"
        role="tablist"
        aria-label="Learning tools"
      >
        <PanelTabButton
          active={activeTab === "ask"}
          icon={<Bot className="h-3.5 w-3.5" />}
          label="Ask AI"
          onClick={() => setActiveTab("ask")}
        />
        <PanelTabButton
          active={activeTab === "visualizations"}
          icon={<Shapes className="h-3.5 w-3.5" />}
          label="Visuals"
          onClick={() => setActiveTab("visualizations")}
        />
        <PanelTabButton
          active={activeTab === "quiz"}
          icon={<ListChecks className="h-3.5 w-3.5" />}
          label="Quiz"
          onClick={() => setActiveTab("quiz")}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-50/40 px-3 py-3 sm:px-4">
        {activeTab === "ask" && (
          <AskTutorPanel
            documentId={documentId}
            currentPageNumber={currentPageNumber}
          />
        )}
        {activeTab !== "ask" && (
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {activeTab === "visualizations" && (
              <VisualizationsPanel
                loading={data === undefined}
                visualizations={(data?.visualizations ?? []) as LearningVisualization[]}
                pageSummaries={(data?.pageSummaries ?? []) as PageSummary[]}
                documentId={documentId}
                currentPageNumber={currentPageNumber}
              />
            )}
            {activeTab === "quiz" && (
              <OverallQuizPanel
                loading={data === undefined}
                quizzes={(data?.quizzes ?? []) as RawQuiz[]}
                pageSummaries={(data?.pageSummaries ?? []) as PageSummary[]}
              />
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

function PanelTabButton({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "relative flex h-11 min-w-0 items-center justify-center gap-1.5 px-2 text-[12px] font-semibold transition-colors",
        active
          ? "bg-slate-100 text-slate-950"
          : "text-slate-500 hover:bg-slate-50 hover:text-slate-950",
      )}
    >
      {icon}
      <span className="truncate">{label}</span>
      {active && (
        <span
          aria-hidden
          className="absolute inset-x-0 -bottom-px h-0.5 bg-slate-950"
        />
      )}
    </button>
  );
}

function VisualizationsPanel({
  loading,
  visualizations,
  pageSummaries,
  documentId,
  currentPageNumber,
}: {
  loading: boolean;
  visualizations: LearningVisualization[];
  pageSummaries: PageSummary[];
  documentId: Id<"documents">;
  currentPageNumber: number;
}) {
  const items = useMemo(
    () =>
      visualizations
        .map((item) => ({
          ...item,
          parsedConfig: readVisualizationConfig(item.config),
        }))
        .filter((item) => item.parsedConfig || item.widget),
    [visualizations],
  );
  const [activeId, setActiveId] = useState<string | null>(null);

  const active = items.find((item) => String(item._id) === activeId) ?? items[0];

  // Cached, playable simulations for this document (one per topic, reactive).
  const cachedSims = useQuery(api.simulations.getForDocument, { documentId });
  const simByKey = useMemo(() => {
    const map = new Map<
      string,
      { status: "ready" | "failed"; html: string | null; title: string }
    >();
    for (const sim of cachedSims ?? []) {
      map.set(sim.key, { status: sim.status, html: sim.html, title: sim.title });
    }
    return map;
  }, [cachedSims]);

  const requestSimulation = useAction(api.simulationActions.requestSimulation);
  const firedRef = useRef<Set<string>>(new Set());

  const generateFor = useCallback(
    (item: (typeof items)[number]) => {
      const key = String(item._id);
      firedRef.current.add(key);
      void requestSimulation({
        documentId,
        currentPageNumber,
        key,
        title: item.title,
        details: item.objective,
        sourcePageNumbers: item.sourcePageNumbers,
      }).catch(() => {
        // Allow a manual retry; the saved "failed" row keeps the auto-pass off.
        firedRef.current.delete(key);
      });
    },
    [requestSimulation, documentId, currentPageNumber],
  );

  // Pre-generate the simulation for every listed topic in the background (in
  // parallel, like the quiz) so opening a topic plays instantly.
  useEffect(() => {
    // Explore-only demo: never kick off live AI generation. Only already-cached
    // simulations are playable.
    if (!GENERATION_ENABLED) return;
    if (cachedSims === undefined) return; // wait until we know what's cached
    for (const item of items) {
      const key = String(item._id);
      if (simByKey.has(key) || firedRef.current.has(key)) continue;
      generateFor(item);
    }
  }, [items, cachedSims, simByKey, generateFor]);

  // Native (browser) fullscreen for the inline simulation.
  const simBoxRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => {
    const el = simBoxRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void el.requestFullscreen().catch(() => {});
    }
  };

  if (loading) {
    return <PanelEmptyState title="Loading visualizations..." />;
  }

  if (!active) {
    return (
      <PanelEmptyState
        title="No visualizations yet"
        detail={
          pageSummaries[0]?.teachingGoal ??
          pageSummaries[0]?.pageSummary ??
          "This lesson has no generated visual exploration."
        }
      />
    );
  }

  const activeKey = String(active._id);
  const activeSim = simByKey.get(activeKey);

  return (
    <div className="flex min-h-0 flex-col gap-3">
      {/* List of simulations (one per topic) with generation status. */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {items.map((item) => {
          const key = String(item._id);
          const status = simByKey.get(key)?.status;
          const activeItem = key === activeKey;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setActiveId(key)}
              className={cn(
                "min-w-44 rounded-md border px-3 py-2 text-left text-xs transition-all",
                activeItem
                  ? "border-slate-950 bg-slate-950 text-white shadow-sm"
                  : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:shadow-sm",
              )}
            >
              <span className="flex items-center gap-1.5">
                <span
                  className={cn(
                    "h-1.5 w-1.5 shrink-0 rounded-full",
                    status === "ready"
                      ? "bg-emerald-400"
                      : status === "failed"
                        ? "bg-red-400"
                        : !GENERATION_ENABLED
                          ? "bg-slate-300"
                          : "animate-pulse bg-amber-400",
                  )}
                  title={
                    status === "ready"
                      ? "Ready"
                      : status === "failed"
                        ? "Failed"
                        : !GENERATION_ENABLED
                          ? "Not generated"
                          : "Building…"
                  }
                />
                <span className="block truncate font-medium">{item.title}</span>
              </span>
              <span className="mt-1 block text-[10px] opacity-70">
                {formatPages(item.sourcePageNumbers)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Inline, playable simulation for the active topic. */}
      {activeSim?.status === "ready" && activeSim.html ? (
        <div className="h-[58vh] min-h-[340px]">
          <div
            ref={simBoxRef}
            className="flex h-full flex-col overflow-hidden rounded-md border border-slate-200 bg-white"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-3 py-1.5">
              <span className="truncate text-xs font-medium text-slate-700">
                {active.title}
              </span>
              <button
                type="button"
                onClick={toggleFullscreen}
                title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-50"
              >
                {isFullscreen ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
                {isFullscreen ? "Exit" : "Fullscreen"}
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <InteractiveWidgetRenderer
                html={activeSim.html}
                title={active.title}
                summary={null}
                fill
                className="h-full"
              />
            </div>
          </div>
        </div>
      ) : !GENERATION_ENABLED ? (
        <div className="flex h-[160px] items-center justify-center rounded-md border border-dashed border-slate-300 bg-white px-4 text-center text-xs text-slate-500">
          This simulation hasn&apos;t been generated yet. AI is off in this
          demo — explore the lessons and simulations that are ready.
        </div>
      ) : activeSim?.status === "failed" ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-4 text-xs text-red-700">
          Couldn&apos;t build this simulation.{" "}
          <button
            type="button"
            onClick={() => generateFor(active)}
            className="font-medium underline underline-offset-2"
          >
            Try again
          </button>
        </div>
      ) : (
        <div className="flex h-[200px] items-center justify-center gap-2 rounded-md border border-dashed border-slate-300 bg-white text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Building an interactive
          simulation…
        </div>
      )}

      {/* Concept reference (nodes / relationships) below the simulation. */}
      {active.parsedConfig ? (
        <VisualizationExplorer
          config={active.parsedConfig}
          sourcePageNumbers={active.sourcePageNumbers}
          objective={active.objective}
        />
      ) : active.widget ? (
        <InteractiveWidgetRenderer
          html={active.widget.html}
          title={active.widget.title}
          summary={active.widget.summary}
          className="rounded-md"
        />
      ) : null}
    </div>
  );
}

function VisualizationExplorer({
  config,
  sourcePageNumbers,
  objective,
}: {
  config: VisualizationConfig;
  sourcePageNumbers: number[];
  objective: string;
}) {
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const activeStep = config.steps[activeStepIndex] ?? config.steps[0];
  const focused = new Set(activeStep?.elementIds ?? []);
  if (selectedElementId) focused.add(selectedElementId);
  const selectedElement =
    config.elements.find((element) => element.id === selectedElementId) ??
    config.elements.find((element) => focused.has(element.id)) ??
    config.elements[0];

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-950">
              {config.title}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {kindLabel(config.kind)} - {formatPages(sourcePageNumbers)}
            </p>
          </div>
          <Network className="h-4 w-4 shrink-0 text-teal-600" />
        </div>
        <p className="mt-3 text-sm leading-relaxed text-slate-700">
          {config.summary}
        </p>
        {objective && (
          <p className="mt-2 text-xs text-slate-500">
            {objective}
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {config.steps.map((step, index) => (
          <button
            key={step.id}
            type="button"
            onClick={() => setActiveStepIndex(index)}
            className={cn(
              "h-8 rounded-md border px-3 text-xs font-semibold transition-colors",
              index === activeStepIndex
                ? "border-slate-950 bg-slate-950 text-white"
                : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50",
            )}
          >
            {index + 1}
          </button>
        ))}
      </div>

      <div className="grid gap-2">
        {config.elements.map((element, index) => (
          <button
            key={element.id}
            type="button"
            onClick={() => setSelectedElementId(element.id)}
            className={cn(
              "rounded-md border p-3 text-left transition-all",
              colorFor(index).border,
              colorFor(index).bg,
              focused.has(element.id)
                ? "shadow-sm ring-2 ring-slate-900/80"
                : "opacity-80 hover:opacity-100",
            )}
          >
            <div className="flex items-start gap-2">
              <span
                className={cn("mt-1 h-2.5 w-2.5 shrink-0 rounded-full", colorFor(index).dot)}
              />
              <span className="min-w-0">
                <span className="block text-sm font-semibold leading-snug">
                  {element.label}
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-slate-600">
                  {element.description}
                </span>
              </span>
            </div>
          </button>
        ))}
      </div>

      {activeStep && (
        <div className="rounded-md border border-slate-200 bg-white p-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            {activeStep.title}
          </p>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">
            {activeStep.narration}
          </p>
        </div>
      )}

      {selectedElement && (
        <div className="rounded-md border border-slate-200 bg-white p-3 text-sm">
          <p className="font-semibold text-slate-950">{selectedElement.label}</p>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            {selectedElement.description}
          </p>
        </div>
      )}

      {config.connections.length > 0 && (
        <div className="space-y-2 rounded-md border border-slate-200 bg-white p-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Relationships
          </p>
          {config.connections.map((connection, index) => (
            <p
              key={`${connection.from}-${connection.to}-${index}`}
              className="text-xs text-slate-600"
            >
              {labelFor(config, connection.from)} -&gt;{" "}
              {labelFor(config, connection.to)}
              {connection.label ? `: ${connection.label}` : ""}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

function OverallQuizPanel({
  loading,
  quizzes,
  pageSummaries,
}: {
  loading: boolean;
  quizzes: RawQuiz[];
  pageSummaries: PageSummary[];
}) {
  const questions = useMemo(
    () => buildOverallQuestions(quizzes, pageSummaries),
    [quizzes, pageSummaries],
  );
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({});
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  if (loading) {
    return <PanelEmptyState title="Loading quiz..." />;
  }

  if (questions.length === 0) {
    return <PanelEmptyState title="No overall quiz yet" />;
  }

  const checkedQuestions = questions.filter((question) => checked[question.id]);
  const correctCount = checkedQuestions.filter((question) =>
    isQuestionCorrect(question, answers[question.id]),
  ).length;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <p className="text-sm font-semibold text-slate-950">Overall quiz</p>
          <p className="text-xs text-slate-500">
            {correctCount}/{checkedQuestions.length || questions.length} checked
          </p>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Reset quiz"
          title="Reset quiz"
          onClick={() => {
            setAnswers({});
            setChecked({});
          }}
        >
          <RotateCcw className="h-4 w-4" />
        </Button>
      </div>

      {questions.map((question, index) => (
        <OverallQuestionCard
          key={question.id}
          question={question}
          index={index}
          answer={answers[question.id]}
          checked={!!checked[question.id]}
          onAnswer={(value) =>
            setAnswers((current) => ({ ...current, [question.id]: value }))
          }
          onCheck={() =>
            setChecked((current) => ({ ...current, [question.id]: true }))
          }
        />
      ))}
    </div>
  );
}

type AnswerValue = string | boolean | Record<string, string>;

type OverallQuestion =
  | {
      id: string;
      kind: "mcq";
      pageNumber: number | null;
      prompt: string;
      choices: string[];
      answer: string;
      explanation: string;
    }
  | {
      id: string;
      kind: "fill_blank";
      pageNumber: number | null;
      prompt: string;
      answer: string;
      explanation: string;
    }
  | {
      id: string;
      kind: "true_false";
      pageNumber: number | null;
      prompt: string;
      answer: boolean;
      explanation: string;
    }
  | {
      id: string;
      kind: "match";
      pageNumber: null;
      prompt: string;
      pairs: MatchPair[];
      explanation: string;
    };

type MatchPair = {
  id: string;
  prompt: string;
  answer: string;
  pageNumber: number | null;
};

function OverallQuestionCard({
  question,
  index,
  answer,
  checked,
  onAnswer,
  onCheck,
}: {
  question: OverallQuestion;
  index: number;
  answer: AnswerValue | undefined;
  checked: boolean;
  onAnswer: (value: AnswerValue) => void;
  onCheck: () => void;
}) {
  const correct = checked && isQuestionCorrect(question, answer);
  const canCheck = hasAnswer(question, answer);

  return (
    <div className="rounded-md border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            {questionLabel(question.kind)} - {question.pageNumber ? `Page ${question.pageNumber}` : "Document"}
          </p>
          <p className="mt-1 text-sm font-medium leading-relaxed text-slate-900">
            {index + 1}. {question.prompt}
          </p>
        </div>
        {checked && (
          <span
            className={cn(
              "rounded-full p-1",
              correct
                ? "bg-emerald-50 text-emerald-700"
                : "bg-red-50 text-red-700",
            )}
          >
            {correct ? (
              <CheckCircle2 className="h-4 w-4" />
            ) : (
              <XCircle className="h-4 w-4" />
            )}
          </span>
        )}
      </div>

      <div className="mt-3">
        {question.kind === "mcq" && (
          <ChoiceButtons
            choices={question.choices}
            value={typeof answer === "string" ? answer : ""}
            disabled={checked}
            onChange={onAnswer}
          />
        )}
        {question.kind === "fill_blank" && (
          <Input
            value={typeof answer === "string" ? answer : ""}
            disabled={checked}
            placeholder="Type your answer"
            onChange={(event) => onAnswer(event.target.value)}
          />
        )}
        {question.kind === "true_false" && (
          <div className="grid grid-cols-2 gap-2">
            {[true, false].map((value) => (
              <button
                key={String(value)}
                type="button"
                disabled={checked}
                onClick={() => onAnswer(value)}
                className={cn(
                  "h-10 rounded-md border text-sm font-medium transition-colors",
                  answer === value
                    ? "border-slate-950 bg-slate-950 text-white"
                    : "border-slate-200 bg-white hover:bg-slate-50",
                )}
              >
                {value ? "True" : "False"}
              </button>
            ))}
          </div>
        )}
        {question.kind === "match" && (
          <MatchQuestion
            pairs={question.pairs}
            value={isRecordAnswer(answer) ? answer : {}}
            disabled={checked}
            onChange={onAnswer}
          />
        )}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <Button
          type="button"
          size="sm"
          variant={checked ? "secondary" : "default"}
          disabled={!canCheck || checked}
          onClick={onCheck}
        >
          Check
        </Button>
        {checked && (
          <p className="text-right text-xs text-slate-500">
            {correct ? "Correct" : question.explanation}
          </p>
        )}
      </div>
    </div>
  );
}

function ChoiceButtons({
  choices,
  value,
  disabled,
  onChange,
}: {
  choices: string[];
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-2">
      {choices.map((choice) => (
        <button
          key={choice}
          type="button"
          disabled={disabled}
          onClick={() => onChange(choice)}
          className={cn(
            "w-full rounded-md border px-3 py-2 text-left text-xs leading-relaxed transition-colors",
            value === choice
              ? "border-slate-950 bg-slate-950 text-white"
              : "border-slate-200 bg-white hover:bg-slate-50",
          )}
        >
          {choice}
        </button>
      ))}
    </div>
  );
}

function MatchQuestion({
  pairs,
  value,
  disabled,
  onChange,
}: {
  pairs: MatchPair[];
  value: Record<string, string>;
  disabled: boolean;
  onChange: (value: Record<string, string>) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const assignedAnswerIds = new Set(Object.values(value));
  const answers = [...pairs].sort((a, b) => a.answer.localeCompare(b.answer));

  const assign = (promptId: string, answerId: string | null) => {
    const next = { ...value };
    if (!answerId) {
      delete next[promptId];
    } else {
      for (const key of Object.keys(next)) {
        if (next[key] === answerId) delete next[key];
      }
      next[promptId] = answerId;
    }
    onChange(next);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {answers.map((pair) => {
          const used = assignedAnswerIds.has(pair.id);
          return (
            <button
              key={pair.id}
              type="button"
              draggable={!disabled}
              disabled={disabled}
              onDragStart={(event) => {
                event.dataTransfer.setData("text/plain", pair.id);
                setDragging(pair.id);
              }}
              onDragEnd={() => setDragging(null)}
              onClick={() => setSelected(selected === pair.id ? null : pair.id)}
              className={cn(
                "rounded-md border px-2.5 py-1.5 text-xs transition-colors",
                selected === pair.id
                  ? "border-slate-950 bg-slate-950 text-white"
                  : used
                    ? "border-slate-200 bg-slate-100 text-slate-400"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
              )}
            >
              {pair.answer}
            </button>
          );
        })}
      </div>

      <div className="space-y-2">
        {pairs.map((pair) => {
          const assigned = pairs.find((item) => item.id === value[pair.id]);
          return (
            <div
              key={pair.id}
              onDragOver={(event) => {
                if (!disabled) event.preventDefault();
              }}
              onDrop={(event) => {
                if (disabled) return;
                event.preventDefault();
                assign(
                  pair.id,
                  event.dataTransfer.getData("text/plain") || dragging,
                );
              }}
              onClick={() => {
                if (!disabled && selected) {
                  assign(pair.id, selected);
                  setSelected(null);
                }
              }}
              className="rounded-md border border-dashed border-slate-300 bg-white p-2"
            >
              <p className="text-xs font-medium text-slate-700">
                {pair.prompt}
              </p>
              <div className="mt-2 flex min-h-9 items-center justify-between gap-2 rounded-md bg-slate-50 px-2 py-1 text-xs">
                <span className={assigned ? "" : "text-slate-400"}>
                  {assigned?.answer ?? "Drop answer here"}
                </span>
                {assigned && !disabled && (
                  <button
                    type="button"
                    className="text-slate-500 hover:text-slate-950"
                    onClick={(event) => {
                      event.stopPropagation();
                      assign(pair.id, null);
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function buildOverallQuestions(
  quizzes: RawQuiz[],
  pageSummaries: PageSummary[],
): OverallQuestion[] {
  const source = quizzes
    .filter((quiz) => quiz.question.trim() && quiz.answer.trim())
    .slice(0, 16);
  const questions: OverallQuestion[] = [];

  for (const [index, quiz] of source.entries()) {
    const choices = normalizeChoices(quiz);
    if (index % 3 === 0 && choices.length >= 2) {
      questions.push({
        id: `mcq-${quiz._id}`,
        kind: "mcq",
        pageNumber: quiz.pageNumber,
        prompt: quiz.question,
        choices,
        answer: quiz.answer,
        explanation: quiz.explanation,
      });
    } else if (index % 3 === 1) {
      questions.push({
        id: `fill-${quiz._id}`,
        kind: "fill_blank",
        pageNumber: quiz.pageNumber,
        prompt: blankPrompt(quiz),
        answer: quiz.answer,
        explanation: `Answer: ${quiz.answer}. ${quiz.explanation}`,
      });
    } else {
      const falseChoice = choices.find((choice) => choice !== quiz.answer);
      const useFalse = Boolean(falseChoice) && index % 2 === 0;
      questions.push({
        id: `tf-${quiz._id}`,
        kind: "true_false",
        pageNumber: quiz.pageNumber,
        prompt: `The answer to "${shorten(quiz.question, 92)}" is "${
          useFalse ? falseChoice : quiz.answer
        }".`,
        answer: !useFalse,
        explanation: `Correct answer: ${quiz.answer}. ${quiz.explanation}`,
      });
    }
  }

  if (source.length >= 2) {
    const pairs = source.slice(0, 4).map((quiz) => ({
      id: String(quiz._id),
      prompt: `${quiz.pageNumber ? `Page ${quiz.pageNumber}: ` : ""}${shorten(
        quiz.question,
        88,
      )}`,
      answer: shorten(quiz.answer, 48),
      pageNumber: quiz.pageNumber,
    }));
    questions.splice(Math.min(3, questions.length), 0, {
      id: "match-document-quiz",
      kind: "match",
      pageNumber: null,
      prompt: "Match each question with its answer.",
      pairs,
      explanation: "Every prompt should be paired with its correct answer.",
    });
  } else if (pageSummaries.length >= 2) {
    questions.push({
      id: "match-page-summaries",
      kind: "match",
      pageNumber: null,
      prompt: "Match each page with its main idea.",
      pairs: pageSummaries.slice(0, 4).map((summary) => ({
        id: String(summary.pageNumber),
        prompt: `Page ${summary.pageNumber}`,
        answer: shorten(summary.teachingGoal ?? summary.pageSummary, 56),
        pageNumber: summary.pageNumber,
      })),
      explanation: "Each page should match its own main idea.",
    });
  }

  return questions.slice(0, 12);
}

function normalizeChoices(quiz: RawQuiz): string[] {
  const choices = quiz.choices.filter(
    (choice): choice is string => typeof choice === "string" && choice.trim().length > 0,
  );
  const unique = Array.from(new Set([quiz.answer, ...choices]));
  return unique.slice(0, 5);
}

function blankPrompt(quiz: RawQuiz): string {
  if (
    quiz.answer.length >= 3 &&
    quiz.question.toLowerCase().includes(quiz.answer.toLowerCase())
  ) {
    return quiz.question.replace(new RegExp(escapeRegExp(quiz.answer), "i"), "_____");
  }
  return `${quiz.question} Answer: _____`;
}

function isQuestionCorrect(
  question: OverallQuestion,
  answer: AnswerValue | undefined,
): boolean {
  if (question.kind === "mcq" || question.kind === "fill_blank") {
    return (
      typeof answer === "string" &&
      normalizeAnswer(answer) === normalizeAnswer(question.answer)
    );
  }
  if (question.kind === "true_false") {
    return answer === question.answer;
  }
  if (!isRecordAnswer(answer)) return false;
  return question.pairs.every((pair) => answer[pair.id] === pair.id);
}

function hasAnswer(question: OverallQuestion, answer: AnswerValue | undefined) {
  if (question.kind === "match") {
    return (
      isRecordAnswer(answer) &&
      question.pairs.every((pair) => Boolean(answer[pair.id]))
    );
  }
  if (question.kind === "true_false") return typeof answer === "boolean";
  return typeof answer === "string" && answer.trim().length > 0;
}

function isRecordAnswer(value: AnswerValue | undefined): value is Record<string, string> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function PanelEmptyState({
  title,
  detail,
}: {
  title: string;
  detail?: string;
}) {
  return (
    <div className="rounded-md border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-500">
      <div className="flex items-center gap-2 font-medium text-slate-700">
        <HelpCircle className="h-4 w-4" />
        {title}
      </div>
      {detail && <p className="mt-2 text-xs leading-relaxed">{detail}</p>}
    </div>
  );
}

function questionLabel(kind: OverallQuestion["kind"]) {
  switch (kind) {
    case "mcq":
      return "MCQ";
    case "fill_blank":
      return "Fill blank";
    case "true_false":
      return "True/False";
    case "match":
      return "Match";
  }
}

function kindLabel(kind: VisualizationConfig["kind"]) {
  switch (kind) {
    case "flow":
      return "Flow";
    case "comparison":
      return "Comparison";
    case "steps":
      return "Steps";
    case "concept_map":
      return "Concept map";
  }
}

function labelFor(config: VisualizationConfig, id: string) {
  return config.elements.find((element) => element.id === id)?.label ?? id;
}

function colorFor(index: number) {
  const colors = [
    {
      border: "border-sky-300",
      bg: "bg-sky-50",
      dot: "bg-sky-500",
    },
    {
      border: "border-emerald-300",
      bg: "bg-emerald-50",
      dot: "bg-emerald-500",
    },
    {
      border: "border-amber-300",
      bg: "bg-amber-50",
      dot: "bg-amber-500",
    },
    {
      border: "border-rose-300",
      bg: "bg-rose-50",
      dot: "bg-rose-500",
    },
    {
      border: "border-violet-300",
      bg: "bg-violet-50",
      dot: "bg-violet-500",
    },
  ];
  return colors[index % colors.length];
}

function formatPages(pages: number[]) {
  if (pages.length === 0) return "Document";
  if (pages.length === 1) return `Page ${pages[0]}`;
  return `Pages ${pages.join(", ")}`;
}

function normalizeAnswer(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function shorten(value: string, maxLength: number) {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1)).trim()}...`;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
