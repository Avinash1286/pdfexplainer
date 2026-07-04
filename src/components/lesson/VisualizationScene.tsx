"use client";

import type {
  VisualizationConfig,
  VisualizationState,
} from "./actionEngine";

const PALETTE = [
  {
    border: "border-sky-300 dark:border-sky-700",
    bg: "bg-sky-50 dark:bg-sky-950/30",
    dot: "bg-sky-500",
  },
  {
    border: "border-emerald-300 dark:border-emerald-700",
    bg: "bg-emerald-50 dark:bg-emerald-950/30",
    dot: "bg-emerald-500",
  },
  {
    border: "border-amber-300 dark:border-amber-700",
    bg: "bg-amber-50 dark:bg-amber-950/30",
    dot: "bg-amber-500",
  },
  {
    border: "border-rose-300 dark:border-rose-700",
    bg: "bg-rose-50 dark:bg-rose-950/30",
    dot: "bg-rose-500",
  },
  {
    border: "border-violet-300 dark:border-violet-700",
    bg: "bg-violet-50 dark:bg-violet-950/30",
    dot: "bg-violet-500",
  },
];

export function VisualizationScene({
  state,
  width,
}: {
  state: VisualizationState;
  width: number;
}) {
  const config = state.config;
  if (!config) {
    return (
      <div className="flex aspect-video w-full items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
        Visualization is being prepared.
      </div>
    );
  }

  const visible =
    state.visibleElementIds.length > 0
      ? new Set(state.visibleElementIds)
      : new Set(config.elements.map((element) => element.id));
  const focused = new Set(state.focusedElementIds);
  const activeStep =
    config.steps.find((step) => step.id === state.activeStepId) ??
    config.steps[0] ??
    null;

  return (
    <div
      className="mx-auto overflow-hidden rounded-md border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-950"
      style={{ width: Math.min(width, 980), maxWidth: "100%" }}
    >
      <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
            {kindLabel(config.kind)}
          </span>
          <h3 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
            {config.title}
          </h3>
        </div>
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
          {config.summary}
        </p>
      </div>

      <div className="p-4">
        {config.kind === "flow" ? (
          <FlowLayout config={config} visible={visible} focused={focused} />
        ) : config.kind === "comparison" ? (
          <ComparisonLayout config={config} visible={visible} focused={focused} />
        ) : (
          <GridLayout config={config} visible={visible} focused={focused} />
        )}
      </div>

      {activeStep && (
        <div className="border-t border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            {activeStep.title}
          </p>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            {activeStep.narration}
          </p>
        </div>
      )}
    </div>
  );
}

function FlowLayout({
  config,
  visible,
  focused,
}: {
  config: VisualizationConfig;
  visible: Set<string>;
  focused: Set<string>;
}) {
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-stretch">
      {config.elements.map((element, index) => (
        <div key={element.id} className="flex min-w-0 flex-1 items-center gap-3">
          <VisualizationCard
            element={element}
            index={index}
            visible={visible.has(element.id)}
            focused={focused.has(element.id)}
          />
          {index < config.elements.length - 1 && (
            <div className="hidden min-w-8 text-center text-xs font-semibold text-slate-400 lg:block">
              -&gt;
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function ComparisonLayout({
  config,
  visible,
  focused,
}: {
  config: VisualizationConfig;
  visible: Set<string>;
  focused: Set<string>;
}) {
  const groups = groupElements(config);
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {groups.map(([group, elements]) => (
        <div
          key={group}
          className="rounded-md border border-slate-200 p-3 dark:border-slate-800"
        >
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {group}
          </p>
          <div className="grid gap-2">
            {elements.map((element, index) => (
              <VisualizationCard
                key={element.id}
                element={element}
                index={index}
                visible={visible.has(element.id)}
                focused={focused.has(element.id)}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function GridLayout({
  config,
  visible,
  focused,
}: {
  config: VisualizationConfig;
  visible: Set<string>;
  focused: Set<string>;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {config.elements.map((element, index) => (
        <VisualizationCard
          key={element.id}
          element={element}
          index={index}
          visible={visible.has(element.id)}
          focused={focused.has(element.id)}
        />
      ))}
    </div>
  );
}

function VisualizationCard({
  element,
  index,
  visible,
  focused,
}: {
  element: VisualizationConfig["elements"][number];
  index: number;
  visible: boolean;
  focused: boolean;
}) {
  const color = PALETTE[index % PALETTE.length];
  return (
    <div
      className={[
        "min-h-28 rounded-md border p-3 transition-all duration-200",
        color.border,
        color.bg,
        visible ? "opacity-100" : "opacity-25",
        focused
          ? "scale-[1.02] shadow-md ring-2 ring-slate-900/80 dark:ring-slate-100/80"
          : "shadow-sm",
      ].join(" ")}
    >
      <div className="flex items-start gap-2">
        <span
          className={[
            "mt-1 h-2.5 w-2.5 shrink-0 rounded-full",
            color.dot,
          ].join(" ")}
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold leading-snug text-slate-950 dark:text-slate-50">
            {element.label}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            {element.description}
          </p>
        </div>
      </div>
    </div>
  );
}

function groupElements(config: VisualizationConfig) {
  const groups = new Map<string, VisualizationConfig["elements"]>();
  for (const [index, element] of config.elements.entries()) {
    const key =
      element.group?.trim() ||
      (index < Math.ceil(config.elements.length / 2) ? "A" : "B");
    groups.set(key, [...(groups.get(key) ?? []), element]);
  }
  return Array.from(groups.entries()).slice(0, 4);
}

function kindLabel(kind: VisualizationConfig["kind"]) {
  switch (kind) {
    case "flow":
      return "Flow";
    case "comparison":
      return "Compare";
    case "steps":
      return "Steps";
    case "concept_map":
      return "Map";
  }
}
