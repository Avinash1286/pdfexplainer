// Demo mode switch (client-side).
//
// When `NEXT_PUBLIC_DEMO` is on, visitors can upload PDFs and generate lessons.
// When it's off (the default), the site is explore-only: visitors can watch
// every already-generated lesson but cannot create, retry, or delete documents.
// The backend enforces the same flag via the `DEMO` Convex env var.
const raw = (process.env.NEXT_PUBLIC_DEMO ?? "").toLowerCase();

export const GENERATION_ENABLED =
  raw === "on" || raw === "true" || raw === "1";
