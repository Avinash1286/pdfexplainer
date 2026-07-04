"use client";

import { createContext, useContext } from "react";
import { GripVertical } from "lucide-react";
import {
  Group,
  Panel,
  Separator,
  type GroupProps,
  type PanelProps,
  type SeparatorProps,
} from "react-resizable-panels";
import { cn } from "@/lib/utils";

const ResizablePanelContext = createContext<"horizontal" | "vertical">(
  "horizontal",
);

const ResizablePanelGroup = ({
  direction = "horizontal",
  className,
  ...props
}: Omit<GroupProps, "orientation"> & {
  direction?: "horizontal" | "vertical";
}) => (
  <ResizablePanelContext value={direction}>
    <Group
      orientation={direction}
      className={cn(
        "flex h-full w-full data-[panel-group-direction=vertical]:flex-col",
        className,
      )}
      data-panel-group-direction={direction}
      {...props}
    />
  </ResizablePanelContext>
);

const ResizablePanel = (props: PanelProps) => <Panel {...props} />;

const ResizableHandle = ({
  withHandle,
  className,
  ...props
}: SeparatorProps & {
  withHandle?: boolean;
}) => {
  const direction = useContext(ResizablePanelContext);

  return (
    <Separator
      className={cn(
        "relative z-10 flex shrink-0 items-center justify-center bg-transparent transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40",
        direction === "horizontal"
          ? "w-2 cursor-col-resize after:absolute after:inset-y-3 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-slate-200 hover:after:bg-brand-400 dark:after:bg-slate-800"
          : "h-2 w-full cursor-row-resize after:absolute after:left-3 after:right-3 after:top-1/2 after:h-px after:-translate-y-1/2 after:bg-slate-200 hover:after:bg-brand-400 dark:after:bg-slate-800",
        className,
      )}
      {...props}
    >
      {withHandle && (
        <div
          className={cn(
            "z-10 flex items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 shadow-sm transition-colors",
            "hover:border-brand-300 hover:text-brand-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-500 dark:hover:border-brand-700 dark:hover:text-brand-300",
            direction === "horizontal" ? "h-9 w-4" : "h-4 w-9",
          )}
        >
          <GripVertical
            className={cn("h-3.5 w-3.5", direction === "vertical" && "rotate-90")}
          />
        </div>
      )}
    </Separator>
  );
};

export { ResizablePanelGroup, ResizablePanel, ResizableHandle };
