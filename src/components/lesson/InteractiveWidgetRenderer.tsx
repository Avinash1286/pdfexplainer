"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { WidgetMessage } from "./actionEngine";
import { cn } from "@/lib/utils";

export interface InteractiveWidgetRendererHandle {
  postMessage: (message: WidgetMessage) => void;
}

export interface InteractiveWidgetRendererProps {
  html: string | null;
  title: string;
  summary: string | null;
  onReady?: () => void;
  onFailure?: (reason: string) => void;
  className?: string;
  /** Fill the parent (flex column, no card chrome/title) — e.g. fullscreen. */
  fill?: boolean;
}

// Renders a sandboxed iframe with the AI-generated widget HTML.
// Communication happens via window.postMessage in both directions.
//
// Trust model:
// - The iframe runs with sandbox="allow-scripts" (no allow-same-origin) so
//   the script inside cannot read host cookies or storage.
// - The host posts messages from this component into the iframe.
// - The iframe can send messages back; we drop anything that isn't a known
//   channel.
//
// If the HTML never finishes loading inside a short window we surface the
// rendering error so the broken widget is visible instead of replaced.
export const InteractiveWidgetRenderer = forwardRef<
  InteractiveWidgetRendererHandle,
  InteractiveWidgetRendererProps
>(function InteractiveWidgetRenderer(
  { html, title, summary, onReady, onFailure, className, fill },
  ref,
) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const onReadyRef = useRef(onReady);
  const onFailureRef = useRef(onFailure);

  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);
  useEffect(() => {
    onFailureRef.current = onFailure;
  }, [onFailure]);

  useImperativeHandle(
    ref,
    () => ({
      postMessage(message: WidgetMessage) {
        const iframe = iframeRef.current;
        if (!iframe || !iframe.contentWindow) return;
        iframe.contentWindow.postMessage(message, "*");
      },
    }),
    [],
  );

  useEffect(() => {
    if (!html) {
      const reason = "Widget HTML missing.";
      setFailed(reason);
      onFailureRef.current?.(reason);
      return;
    }
    // The iframe is sandboxed WITHOUT allow-same-origin (so its script cannot
    // touch the host), which also means we cannot read its contentDocument to
    // verify rendering — any such check is always "empty" and would falsely
    // report failure. We rely on the iframe's load event (onLoad) instead and
    // trust the generated, self-contained HTML to render itself.
    setFailed(null);
    setReady(false);
  }, [html]);

  useEffect(() => {
    if (!ready) return;
    const onMessage = (event: MessageEvent) => {
      if (!event.data || typeof event.data !== "object") return;
      const data = event.data as { channel?: string };
      if (data.channel !== "widget") return;
      // Reserved for future widget-to-host messages (e.g. learner submitted).
      // For now we just ignore.
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [ready]);

  if (failed) {
    return (
      <div
        className={[
          "flex flex-col gap-3 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200",
          className ?? "",
        ].join(" ")}
      >
        <div>
          <strong>Widget unavailable.</strong> {failed}
        </div>
        <p className="text-xs text-amber-800/80">
          This widget needs to be regenerated before the lesson can use it.
        </p>
      </div>
    );
  }

  return (
    <div
      className={cn(
        fill
          ? "flex h-full min-h-0 flex-col"
          : "flex flex-col gap-3 rounded-md border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-950",
        className,
      )}
    >
      {!fill && (
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">{title}</h3>
            {summary && <p className="text-xs text-slate-500">{summary}</p>}
          </div>
        </div>
      )}
      <div
        className={cn(
          "relative w-full overflow-hidden rounded-md border border-slate-200 bg-white dark:border-slate-800",
          fill ? "min-h-0 flex-1" : "h-[420px]",
        )}
      >
        <iframe
          ref={iframeRef}
          title={title}
          srcDoc={html ?? undefined}
          sandbox="allow-scripts"
          className="h-full w-full"
          onLoad={() => {
            setReady(true);
            onReadyRef.current?.();
          }}
          onError={() => {
            const reason = "Widget iframe failed to load.";
            setFailed(reason);
            onFailureRef.current?.(reason);
          }}
        />
      </div>
    </div>
  );
});
