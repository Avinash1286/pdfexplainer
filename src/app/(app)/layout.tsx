"use client";

import Link from "next/link";
import { GraduationCap, HelpCircle, Home } from "lucide-react";
import { useEffect } from "react";
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { cn } from "@/lib/utils";

export default function AppLayout({
  children,
}: {
  children: ReactNode;
}) {
  const ensureUser = useMutation(api.users.ensureCurrentUser);
  const pathname = usePathname();

  useEffect(() => {
    // Ensure the shared demo user row exists (no auth). Best-effort.
    ensureUser({}).catch(() => {});
  }, [ensureUser]);

  const isLessonRoute = /\/documents\/[^/]+\/lesson/.test(pathname);

  return (
    <div className="flex min-h-screen flex-col bg-[var(--color-canvas)] text-slate-900 dark:text-slate-100">
      {/* Top app bar — minimal on lesson routes so the player gets full bleed */}
      {!isLessonRoute && (
        <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-xl">
          <div className="mx-auto flex h-16 w-full max-w-[1500px] items-center justify-between px-4 sm:px-6">
            <div className="flex items-center gap-6 sm:gap-9">
              <Link
                href="/"
                className="text-xl font-bold tracking-tight text-slate-900"
              >
                PDF Explainer
              </Link>

              <nav className="flex items-center gap-1 sm:gap-2">
                <NavTab href="/" active={pathname === "/"} icon={<Home className="h-4 w-4" />}>
                  Home
                </NavTab>
                <NavTab
                  href="/courses"
                  active={pathname.startsWith("/courses")}
                  icon={<GraduationCap className="h-4 w-4" />}
                >
                  Courses
                </NavTab>
              </nav>
            </div>

            <div className="flex items-center gap-1.5">
              <Link
                href="/"
                className="hidden rounded-full p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 sm:inline-flex"
                aria-label="Help"
                title="Help"
              >
                <HelpCircle className="h-5 w-5" />
              </Link>
            </div>
          </div>
        </header>
      )}

      <main
        className={cn(
          "flex-1",
          isLessonRoute
            ? "min-h-screen w-full"
            : "mx-auto w-full max-w-[1500px] px-4 py-8 sm:px-6 lg:py-10",
        )}
      >
        {children}
      </main>
    </div>
  );
}

function NavTab({
  href,
  active,
  icon,
  children,
}: {
  href: string;
  active: boolean;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className={cn(
        "inline-flex items-center gap-1.5 border-b-2 px-1.5 pb-0.5 pt-1 text-[15px] font-medium transition-colors",
        active
          ? "border-slate-900 text-slate-900"
          : "border-transparent text-slate-500 hover:text-slate-900",
      )}
    >
      {icon}
      {children}
    </Link>
  );
}
