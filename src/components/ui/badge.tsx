import * as React from "react";
import { cn } from "@/lib/utils";

export function Badge({
  className,
  variant = "default",
  dot = false,
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & {
  variant?:
    | "default"
    | "secondary"
    | "outline"
    | "brand"
    | "success"
    | "warning"
    | "destructive";
  dot?: boolean;
}) {
  const variants = {
    default:
      "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900",
    secondary:
      "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
    outline:
      "border border-slate-200 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200",
    brand:
      "bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200 dark:bg-brand-950 dark:text-brand-200 dark:ring-brand-900",
    success:
      "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-900",
    warning:
      "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-900",
    destructive:
      "bg-red-50 text-red-700 ring-1 ring-inset ring-red-200 dark:bg-red-950/50 dark:text-red-200 dark:ring-red-900",
  } as const;

  const dotColors = {
    default: "bg-white dark:bg-slate-900",
    secondary: "bg-slate-500",
    outline: "bg-slate-500",
    brand: "bg-brand-500",
    success: "bg-emerald-500",
    warning: "bg-amber-500",
    destructive: "bg-red-500",
  } as const;

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium leading-none",
        variants[variant],
        className,
      )}
      {...props}
    >
      {dot && (
        <span
          aria-hidden
          className={cn("h-1.5 w-1.5 rounded-full", dotColors[variant])}
        />
      )}
      {children}
    </span>
  );
}
