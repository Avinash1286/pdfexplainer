"use client";

import { ReactNode, useMemo } from "react";
import { ConvexProvider, ConvexReactClient } from "convex/react";

// We construct the Convex client lazily so we don't crash at module import
// time if the env var isn't set yet (useful during initial setup).
function useConvexClient(): ConvexReactClient {
  return useMemo(() => {
    const url = process.env.NEXT_PUBLIC_CONVEX_URL;
    if (!url || url.startsWith("https://your-project")) {
      // Helpful in-app warning instead of a cryptic Convex error.
      console.warn(
        "NEXT_PUBLIC_CONVEX_URL is not configured. Convex queries will fail until you run `npx convex dev` and set the URL in .env.local.",
      );
    }
    return new ConvexReactClient(url ?? "https://placeholder.convex.cloud");
  }, []);
}

export function Providers({ children }: { children: ReactNode }) {
  const convex = useConvexClient();
  return <ConvexProvider client={convex}>{children}</ConvexProvider>;
}
