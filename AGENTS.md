<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version (Next.js 16) has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.

Key changes to remember:
- `cookies()`, `headers()`, `draftMode()`, `params`, `searchParams` are **async only**. Always `await` them.
- `middleware.ts` was renamed to `proxy.ts` (this project uses `src/proxy.ts`).
- Turbopack is the default for `next dev` and `next build`.
<!-- END:nextjs-agent-rules -->

# PDF Explainer

AI web app that takes a teacher PDF and turns each page into an interactive AI-narrated lesson with synchronized overlays (pointer, highlight, callout, etc.).

The big idea (from `imp.md`): **the PDF stays the visual background — AI teaches on top of it.**

## Stack

- Next.js 16 (App Router, Turbopack, React 19)
- Tailwind v4
- Clerk for auth
- Convex for DB + storage + scheduled background actions
- Vertex AI (Gemini) for LLM page analysis + tutor chat + TTS narration
- pdfjs-dist 5.x for PDF text extraction (Node action) and viewer (client)

## Commands

```bash
# Install (also copies the PDF.js worker to public/)
npm install

# Frontend dev server
npm run dev

# Convex dev (separate terminal — pushes schema + functions live)
npm run convex:dev

# Production build
npm run build

# Typecheck + lint
npm run typecheck
npm run lint
```

## Required setup (one-time)

1. Copy `env.example` -> `.env.local` and fill in:
   - Clerk publishable + secret keys
   - Clerk Frontend API URL (the Issuer from the JWT template named `convex`)
   - Convex deployment URL (auto-filled by `npx convex dev`)
   - `GCP_PROJECT_ID`, `GCP_LOCATION`, model names
2. Create a Google Cloud service account with Vertex AI User role. Download its key JSON.
3. Tell Convex about the credentials:
   ```bash
   npx convex env set GOOGLE_APPLICATION_CREDENTIALS_JSON "$(cat ./gcp-service-account.json)"
   npx convex env set GCP_PROJECT_ID "your-project-id"
   npx convex env set GCP_LOCATION "global"
   npx convex env set GEMINI_MODEL "gemini-3.5-flash"
   npx convex env set GEMINI_TTS_MODEL "gemini-3.1-flash-tts-preview"
   npx convex env set GEMINI_TTS_VOICE "Kore"
   # Primary narration voice: Google Cloud TTS (Chirp 3 HD). Gemini TTS is the fallback.
   npx convex env set GOOGLE_CLOUD_TTS_ENABLED "true"
   npx convex env set GOOGLE_CLOUD_TTS_VOICE "en-US-Chirp3-HD-Achernar"
   npx convex env set CLERK_FRONTEND_API_URL "https://your-app.clerk.accounts.dev"
   ```
4. In Clerk dashboard, create a JWT template named `convex` with `aud: convex`. Copy the Issuer URL into both `NEXT_PUBLIC_CLERK_FRONTEND_API_URL` (env.local) and `CLERK_FRONTEND_API_URL` (Convex env).

## Project layout

```
src/
  app/                # Next.js App Router routes
    page.tsx            # Landing page
    sign-in/, sign-up/  # Clerk
    dashboard/
      page.tsx          # Library + upload
      documents/[documentId]/
        page.tsx          # Processing status
        lesson/page.tsx   # Lesson player (core feature)
  components/
    ui/             # shadcn-style primitives (Button, Input, Progress, ...)
    upload/         # PdfUploadDropzone
    dashboard/     # DocumentList, DocumentDetailClient
    lesson/         # LessonPlayer, ScenePlayer, PdfPageCanvas, OverlayLayer,
                    # PlayerControls, AskTutorPanel, SketchCanvas
  lib/utils.ts
  proxy.ts         # Next.js 16 proxy (Clerk middleware)

convex/
  schema.ts         # All tables — users, documents, documentPages, pageTextBlocks,
                    # pageExplanations, pageAudio, pageOverlays, quizzes, processingJobs,
                    # chatSessions, chatMessages.
  auth.config.ts    # Clerk JWT trust config
  aiSchemas.ts      # Zod schemas + TimedOverlay/SegmentTiming types
  documents.ts      # createUploadUrl, createDocument, listMine, getById, deleteDocument
  users.ts          # ensureCurrentUser, me + helpers
  lesson.ts         # listPages, getPageLessonData (the bundle the player needs)
  chat.ts           # mutations + queries (V8 runtime)
  chatActions.ts    # "use node" sendMessage action -> Vertex tutor
  pdfExtract.ts     # PDF text extraction with normalized coords (pdfjs-dist legacy build)
  vertexClient.ts   # Service-account-authenticated Gemini + TTS HTTP client
  googleCloudTts.ts # Plain-text Chirp 3 HD synth — one clip per speech action (primary voice)
  aiPageAnalysis.ts # Gemini call + Zod-validated PageAnalysis output (+ repair pass + fallback)
  aiTutor.ts        # Tutor chat completion grounded in extracted page text
  processing.ts     # "use node" orchestrator action: render -> extract -> analyze -> per-action tts
  processingInternal.ts # Internal mutations/queries used by the orchestrator
```

## Important engineering rules (from imp.md)

- The PDF is the source of truth. We never regenerate slides.
- Coordinates are normalized 0..1 and converted to px at render time.
- AI JSON output is always Zod-validated, with a repair retry and a deterministic fallback.
- Per-page failures must not kill the document (we keep processing the rest).

## Narration & sync

- Narration is **per-action only**: each speech action is synthesized as its own
  audio clip (Google Cloud TTS, Chirp 3 HD plain text — Gemini TTS is the
  fallback). There is no page-level audio file and no SSML `<mark>` timing.
- The playback engine draws a beat's visual, plays that beat's clip
  start-to-finish, then advances — so a highlight can never drift against its
  narration. A short inter-beat pause (`INTER_BEAT_PAUSE_MS` in `actionEngine.ts`)
  gives "point, then talk"; `ScenePlayer` prefetches the next clip to keep gaps tight.
- Clip duration is estimated from word count for the scrubber only; real
  advancement is driven by the audio `ended` event, so sync never depends on it.

## Known follow-ups

- Page image rendering for vision input isn't wired yet (Gemini analysis is currently text-only).
- No usage limits / billing yet. Per-action TTS is one synth call per speech action (~5–9× per page) — watch Cloud TTS quota/cost.
- Models used: `gemini-3.5-flash` for analysis/chat. Narration: Cloud TTS `GOOGLE_CLOUD_TTS_VOICE` (Chirp 3 HD), fallback `GEMINI_TTS_MODEL`.

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->
