"use client";

import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { cn } from "@/lib/utils";
import "katex/dist/katex.min.css";

interface MarkdownMessageProps {
  content: string;
  /** Inverts colours for messages rendered on a dark bubble. */
  variant?: "light" | "dark";
  className?: string;
}

/**
 * Renders Markdown content for chat messages with GitHub-flavoured features
 * (tables, task lists, strikethrough), KaTeX math, and code blocks. Tailwind
 * classes are applied directly to each element so we don't need the
 * `@tailwindcss/typography` plugin (the project doesn't ship with it).
 */
function MarkdownMessageImpl({
  content,
  variant = "light",
  className,
}: MarkdownMessageProps) {
  const dark = variant === "dark";
  return (
    <div
      className={cn(
        "markdown-message text-[12px] leading-relaxed",
        dark ? "text-white/95" : "text-slate-800",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          p: ({ children }) => (
            <p className="mb-2 last:mb-0 whitespace-pre-wrap">{children}</p>
          ),
          h1: ({ children }) => (
            <h3
              className={cn(
                "mt-3 mb-1.5 text-[14px] font-semibold first:mt-0",
                dark ? "text-white" : "text-slate-950",
              )}
            >
              {children}
            </h3>
          ),
          h2: ({ children }) => (
            <h3
              className={cn(
                "mt-3 mb-1.5 text-[13.5px] font-semibold first:mt-0",
                dark ? "text-white" : "text-slate-950",
              )}
            >
              {children}
            </h3>
          ),
          h3: ({ children }) => (
            <h3
              className={cn(
                "mt-3 mb-1.5 text-[13px] font-semibold first:mt-0",
                dark ? "text-white" : "text-slate-950",
              )}
            >
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4
              className={cn(
                "mt-2.5 mb-1 text-[12.5px] font-semibold first:mt-0",
                dark ? "text-white" : "text-slate-950",
              )}
            >
              {children}
            </h4>
          ),
          ul: ({ children }) => (
            <ul className="mb-2 ml-4 list-disc space-y-0.5 last:mb-0">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="mb-2 ml-4 list-decimal space-y-0.5 last:mb-0">
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li className="leading-relaxed">{children}</li>
          ),
          strong: ({ children }) => (
            <strong
              className={cn(
                "font-semibold",
                dark ? "text-white" : "text-slate-950",
              )}
            >
              {children}
            </strong>
          ),
          em: ({ children }) => <em className="italic">{children}</em>,
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                "underline underline-offset-2",
                dark ? "text-teal-200" : "text-teal-700 hover:text-teal-900",
              )}
            >
              {children}
            </a>
          ),
          blockquote: ({ children }) => (
            <blockquote
              className={cn(
                "mb-2 border-l-2 pl-3 italic",
                dark ? "border-white/30 text-white/80" : "border-slate-300 text-slate-600",
              )}
            >
              {children}
            </blockquote>
          ),
          hr: () => (
            <hr
              className={cn(
                "my-3 border-0 border-t",
                dark ? "border-white/15" : "border-slate-200",
              )}
            />
          ),
          code: (props) => {
            // ReactMarkdown's typings don't expose `inline` here, but the
            // rendered AST does. We detect block code by the presence of a
            // language class added by the markdown processor.
            const { className: codeClass, children, ...rest } = props as {
              className?: string;
              children?: React.ReactNode;
            };
            const isBlock = !!codeClass && codeClass.startsWith("language-");
            if (isBlock) {
              return (
                <code className={cn("font-mono text-[12px]", codeClass)} {...rest}>
                  {children}
                </code>
              );
            }
            return (
              <code
                className={cn(
                  "rounded px-1 py-[1px] font-mono text-[11.5px]",
                  dark
                    ? "bg-white/15 text-white"
                    : "bg-slate-100 text-slate-900",
                )}
                {...rest}
              >
                {children}
              </code>
            );
          },
          pre: ({ children }) => (
            <pre
              className={cn(
                "mb-2 overflow-x-auto rounded-md p-2.5 text-[11.5px] last:mb-0",
                dark
                  ? "bg-black/40 text-white/95 ring-1 ring-white/10"
                  : "bg-slate-950 text-slate-50",
              )}
            >
              {children}
            </pre>
          ),
          table: ({ children }) => (
            <div className="mb-2 overflow-x-auto last:mb-0">
              <table
                className={cn(
                  "w-full border-collapse text-left text-[11.5px]",
                  dark ? "text-white/95" : "text-slate-800",
                )}
              >
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead
              className={cn(
                dark ? "bg-white/10" : "bg-slate-50",
              )}
            >
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th
              className={cn(
                "border px-2 py-1 font-semibold",
                dark ? "border-white/15" : "border-slate-200",
              )}
            >
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td
              className={cn(
                "border px-2 py-1 align-top",
                dark ? "border-white/10" : "border-slate-200",
              )}
            >
              {children}
            </td>
          ),
          input: ({ checked, type }) => {
            // GFM task list checkbox.
            if (type !== "checkbox") return null;
            return (
              <input
                type="checkbox"
                checked={!!checked}
                disabled
                className="mr-1 align-middle"
                aria-hidden
              />
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export const MarkdownMessage = memo(MarkdownMessageImpl);
