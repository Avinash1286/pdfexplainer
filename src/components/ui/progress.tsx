import * as React from "react";
import { cn } from "@/lib/utils";

export function Progress({
  value,
  className,
  indeterminate = false,
  tone = "brand",
}: {
  value: number;
  className?: string;
  indeterminate?: boolean;
  tone?: "brand" | "accent" | "neutral";
}) {
  const pct = Math.max(0, Math.min(100, value));

  const toneClass = {
    brand: "bg-brand-600 dark:bg-brand-400",
    accent: "bg-sky-500 dark:bg-sky-400",
    neutral: "bg-slate-700 dark:bg-slate-200",
  }[tone];

  return (
    <div
      className={cn(
        "relative h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800",
        className,
      )}
      role="progressbar"
      aria-valuenow={indeterminate ? undefined : pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      {indeterminate ? (
        <div
          className={cn(
            "absolute inset-y-0 left-0 w-1/3 rounded-full indeterminate-bar",
            toneClass,
          )}
        />
      ) : (
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-500 ease-out",
            toneClass,
          )}
          style={{ width: `${pct}%` }}
        />
      )}
    </div>
  );
}
