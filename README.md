# PDF Explainer

> Upload a teacher PDF and get a guided, AI-narrated lesson played **on top of the original pages** — with synchronized spotlights, a camera that leans into what's being explained, an on-demand tutor, generated quizzes, and playable interactive simulations.

The core idea: **the PDF is the source of truth.** We never regenerate slides or rebuild your document. Instead, the AI teaches over the real page — narrating, pointing, circling, and zooming — exactly the way a good teacher would at a whiteboard.

<p align="center">
  <img src="./public/image1.png" alt="PDF Explainer — home / library" width="90%" />
</p>

<p align="center">
  <img src="./public/image2.png" alt="PDF Explainer — lesson player with synced overlays and tutor" width="90%" />
</p>

---

## Table of contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
  - [High-level overview](#high-level-overview)
  - [Processing pipeline](#processing-pipeline-upload--lesson)
  - [Playback & sync model](#playback--sync-model)
  - [The on-demand tutor](#the-on-demand-tutor)
- [Project structure](#project-structure)
- [Local setup](#local-setup)
- [NPM scripts](#npm-scripts)
- [How the “natural teacher” feel works](#how-the-natural-teacher-feel-works)
- [Notes & limitations](#notes--limitations)

---

## Features

- **Lessons over the real PDF** — the uploaded page stays the fixed visual background; overlays and narration are layered on top.
- **Per-action narration** — each spoken beat is its own audio clip (Google Cloud TTS, Chirp 3 HD), so a highlight can never drift out of sync with the words.
- **Natural teacher focus** — a single spotlight that *glides* between items, a camera that *leans in* toward small details (formulas, single bullets), a laser that *walks* across a sentence's multiple targets, and hand-drawn circling gestures.
- **Accurate region detection** — Gemini returns bounding boxes in its native `box_2d` detection format, snapped to extracted PDF text geometry where possible.
- **On-demand tutor** — ask any question about the current page; answers are grounded in the document, cite their source pages, and can *point on the page* to what they reference.
- **Playable simulations** — the Visuals tab pre-generates self-contained interactive HTML/JS/SVG simulations per topic (cached), rendered inline in a sandboxed iframe with a native fullscreen button.
- **Teaching sketch canvas** — the tutor can write step-by-step KaTeX derivations / diagrams on a board overlay, narrated in sync.
- **Quizzes** — per-page checks during the flow plus an overall quiz in the side panel.
- **Resilient processing** — every AI JSON output is Zod-validated with a repair retry and deterministic fallback; a per-page failure never kills the rest of the document; deleting a document mid-generation cleanly stops the background work.

---

## Tech stack

| Layer | Choice |
|---|---|
| Framework | **Next.js 16** (App Router, Turbopack, React 19) |
| Styling | **Tailwind CSS v4** |
| Auth | **None** — public portfolio build; all data is attributed to one shared demo user |
| Backend / DB / storage / background jobs | **Convex** |
| LLM (page analysis, tutor, sims, sketches) | **Vertex AI — Gemini** (`gemini-3.5-flash`) |
| Narration voice | **Google Cloud Text-to-Speech** (Chirp 3 HD); Gemini TTS fallback |
| PDF extraction & rendering | **pdfjs-dist 5.x** (Node action + client viewer) |
| Math rendering | **KaTeX** |
| Validation | **Zod** |

---

## Architecture

### High-level overview

```mermaid
flowchart LR
    subgraph Client["Browser (Next.js 16 / React 19)"]
        UP[PdfUploadDropzone]
        LP[LessonPlayer / ScenePlayer]
        TUT[AskTutorPanel]
        VIS[Visuals / Simulations]
    end

    subgraph Convex["Convex backend"]
        DB[(Tables + File storage)]
        ORCH["processing.ts<br/>(Node orchestrator + scheduler)"]
        QUERIES["queries / mutations<br/>lesson.ts, documents.ts, chat.ts"]
        ACTIONS["Node actions<br/>tutor / sims / sketches / TTS"]
    end

    subgraph Google["Google Cloud"]
        GEM[Vertex AI · Gemini]
        TTS[Cloud TTS · Chirp 3 HD]
    end

    UP -- upload PDF --> DB
    UP -- createDocument --> ORCH
    ORCH --> GEM
    ORCH --> TTS
    ORCH --> DB
    LP -- reactive query --> QUERIES --> DB
    TUT --> ACTIONS --> GEM
    VIS --> ACTIONS --> GEM
    ACTIONS --> TTS
```

Everything server-side runs inside **Convex**: the database, file storage, and the background actions that call Google. The Next.js app is a thin, reactive client — it reads lesson data through Convex queries (which live-update as processing completes) and triggers Node actions for the tutor, simulations, and sketches.

> **No authentication.** This is a public portfolio build — there is no sign-in. Every visitor sees all generated lessons, all owned by a single shared "demo" user (so the `ownerId` columns keep working). A `DEMO` flag decides whether visitors can generate lessons or only explore existing ones (see [Local setup](#local-setup)).

### Processing pipeline (upload → lesson)

When a PDF is uploaded, `processing.ts` orchestrates a multi-stage pipeline. Each page is processed independently and the document's status streams to the UI in real time.

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant C as Client
    participant CV as Convex (storage + DB)
    participant P as processing.ts (Node action)
    participant G as Gemini
    participant T as Cloud TTS

    U->>C: Choose / drop PDF
    C->>CV: Upload file to storage
    C->>CV: createDocument()
    CV->>P: schedule processing job
    P->>P: Render pages + extract text (pdfjs-dist)
    P->>G: Analyze document context (roles, key concepts)
    loop For each page
        P->>G: Analyze page → PageAnalysis (box_2d regions, narration, overlays)
        Note over P: Zod-validate → repair retry → fallback
        P->>G: Generate teaching actions (focus → speak beats)
        loop For each speech beat
            P->>T: Synthesize one plain-text clip (Chirp 3 HD)
            T-->>CV: Store audio
        end
        P->>CV: Save page targets, actions, audio → mark page ready
    end
    P->>G: Plan overall lesson + activity scenes + quiz
    P->>CV: Finalize document → status "ready"
    CV-->>C: Reactive queries update (pages light up as they finish)
```

Key modules:

- **`pdfExtract.ts`** — extracts text blocks with normalized `0..1` coordinates.
- **`aiPageAnalysis.ts`** — the per-page Gemini call producing a Zod-validated `PageAnalysis` (regions in `box_2d`, narration segments, overlay plan).
- **`pageTargets.ts`** — merges AI vision regions with extracted-text geometry (IoU/containment snapping) into stable `PageTarget`s.
- **`actionGeneration.ts`** — turns analysis into ordered "focus-then-speak" teaching actions.
- **`googleCloudTts.ts`** — synthesizes one clip per speech action (no SSML, no mark timing).
- **`lessonPlanner.ts` / `activitySceneGeneration.ts` / `quizzes.ts`** — the overall lesson flow, interstitial activity scenes, and quizzes.
- **`coverageValidator.ts` / `jsonRepair.ts` / `retry.ts`** — resilience helpers.

### Playback & sync model

The player is **drift-proof by construction** because narration is per-action, not a single page-level track:

```mermaid
flowchart TD
    A[Next beat] --> B[Draw beat's visual<br/>spotlight glides · camera leans in]
    B --> C[Short inter-beat pause<br/>“point, then talk”]
    C --> D[Play this beat's audio clip]
    D --> E{audio 'ended'?}
    E -- no --> D
    E -- yes --> F[Advance cursor]
    F --> A
    F -. prefetch .-> G[Preload next clip]
```

- The engine (`src/components/lesson/actionEngine.ts`) draws a beat, plays *that beat's* clip start-to-finish, then advances — so a highlight can't drift against its narration.
- Clip duration is estimated from word count **only for the scrubber**; real advancement is driven by the audio `ended` event.
- `ScenePlayer` prefetches the next clip to keep gaps tight.

### The on-demand tutor

```mermaid
flowchart LR
    Q[Learner asks / clicks a region] --> A["aiTutor.ts (Node action)"]
    A --> CTX[Build grounded context<br/>current page text + targets]
    CTX --> GEM[Gemini → structured JSON<br/>answer + sources + pointing sequence]
    GEM --> TTS[Per-point Chirp TTS]
    GEM --> UI[Answer in panel · sources cited]
    GEM --> PT[Tutor points on the page<br/>spotlight + narration]
```

---

## Project structure

```
src/
  app/
    (app)/                       # App shell (route group)
      layout.tsx                 # Top bar: logo + Home/Courses tabs
      page.tsx                   # Home: upload (if DEMO on) + recent documents
      courses/page.tsx           # All generated lessons
      documents/[documentId]/
        page.tsx                 # Processing status / detail
        lesson/page.tsx          # Lesson player (core feature)
    layout.tsx                   # Root layout (html/body, providers)
    globals.css                  # Design tokens (Brilliant-style theme) + animations
  components/
    ui/                          # Button, Input, Progress, Badge, ...
    upload/                      # PdfUploadDropzone
    dashboard/                   # DocumentList, DocumentDetailClient
    lesson/                      # LessonPlayer, ScenePlayer, OverlayLayer,
                                 # PdfPageCanvas, actionEngine, AskTutorPanel,
                                 # SketchCanvas, InteractiveWidgetRenderer, ...
  lib/                           # utils, lessonReadiness, demo (DEMO flag)

convex/
  schema.ts                      # All tables (documents, pages, targets, actions,
                                 # audio, quizzes, chat, simulations, ...)
  users.ts                       # Shared demo user (no auth)
  aiSchemas.ts / actionSchemas.ts# Zod schemas + shared types
  documents.ts / lesson.ts       # Public queries/mutations for the client
  processing.ts                  # Node orchestrator (render → analyze → tts → finalize)
  processingInternal.ts          # Internal mutations/queries for the orchestrator
  pdfExtract.ts                  # PDF text extraction (pdfjs-dist)
  aiPageAnalysis.ts / actionGeneration.ts / pageTargets.ts
  lessonPlanner.ts / activitySceneGeneration.ts / quizzes.ts / coverageValidator.ts
  aiTutor.ts / chat.ts / chatActions.ts        # Tutor
  simulationGeneration.ts / simulationActions.ts / simulations.ts   # Playable sims
  sketchGeneration.ts / sketchActions.ts       # Teaching sketch canvas
  vertexClient.ts / googleCloudTts.ts / audioStorage.ts  # Google integration
  jsonRepair.ts / retry.ts       # Resilience helpers
```

---

## Local setup

### Prerequisites

- **Node.js 20+** (Node 22/24 fine)
- A **Convex** account — https://convex.dev
- A **Google Cloud** project with **Vertex AI** and **Cloud Text-to-Speech** APIs enabled, and a **service account** key (JSON) with the *Vertex AI User* role

> No auth provider is required — the app has no sign-in.

### 1. Clone & install

```bash
git clone <your-repo-url> pdfexplainer
cd pdfexplainer
npm install     # postinstall also copies the PDF.js worker into public/
```

### 2. Environment variables

Copy the example and fill it in:

```bash
cp env.example .env.local
```

`.env.local` needs (see `env.example` for the full annotated list):

| Variable | Where to get it |
|---|---|
| `NEXT_PUBLIC_DEMO`, `DEMO` | `on` = visitors can generate lessons; `off` = explore-only (keep both in sync) |
| `NEXT_PUBLIC_CONVEX_URL`, `CONVEX_DEPLOYMENT` | auto-filled by `npx convex dev` (step 4) |
| `GCP_PROJECT_ID`, `GCP_LOCATION` (`global`) | your Google Cloud project |
| `GEMINI_MODEL`, TTS voice/model vars | defaults in `env.example` are sensible |

### 3. Google Cloud service account

1. In Google Cloud, enable the **Vertex AI API** and the **Cloud Text-to-Speech API**.
2. Create a service account with the **Vertex AI User** role and download its JSON key.
3. Save it as `./gcp-service-account.json` (git-ignored).

### 4. Configure Convex

Start Convex once to create/link the deployment (this populates `NEXT_PUBLIC_CONVEX_URL` and `CONVEX_DEPLOYMENT`):

```bash
npx convex dev
```

Then set the backend environment variables the Convex actions need (the service-account key is passed as JSON so it works in the Convex runtime):

```bash
npx convex env set GOOGLE_APPLICATION_CREDENTIALS_JSON "$(cat ./gcp-service-account.json)"
npx convex env set GCP_PROJECT_ID "your-project-id"
npx convex env set GCP_LOCATION "global"
npx convex env set GEMINI_MODEL "gemini-3.5-flash"
npx convex env set GEMINI_TTS_MODEL "gemini-3.1-flash-tts-preview"
npx convex env set GEMINI_TTS_VOICE "Kore"
npx convex env set GOOGLE_CLOUD_TTS_ENABLED "true"
npx convex env set GOOGLE_CLOUD_TTS_VOICE "en-US-Chirp3-HD-Achernar"
# Generation switch (must match NEXT_PUBLIC_DEMO in .env.local):
#   on  -> visitors can upload + generate lessons
#   off -> explore-only (watch existing lessons; upload/delete disabled)
npx convex env set DEMO "on"
```

> On Windows PowerShell, use `Get-Content ./gcp-service-account.json -Raw` in place of `$(cat ...)`.

### 5. Run

Use **two terminals**:

```bash
# Terminal 1 — Convex (pushes schema + functions live, runs background jobs)
npm run convex:dev

# Terminal 2 — Next.js dev server
npm run dev
```

Open **http://localhost:3000**, sign in, upload a PDF, and watch the lesson build.

---

## NPM scripts

| Script | Description |
|---|---|
| `npm run dev` | Next.js dev server (Turbopack) |
| `npm run convex:dev` | Convex dev — pushes schema/functions, runs background actions |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm run convex:deploy` | Deploy Convex functions to production |

---

## How the “natural teacher” feel works

The player is tuned to feel like a person teaching, not a slideshow:

- **Point, then talk** — the beat's visual is drawn, a brief pause lands it, *then* the voice starts.
- **Gliding spotlight** — one persistent spotlight animates between focus regions so your eye follows the movement.
- **Camera lean-in** — the page gently zooms toward small targets (a formula, one bullet) and eases back out for big-picture beats; overlay geometry is corrected for the zoom so highlights stay pixel-accurate.
- **Mid-beat focus walk** — when one sentence mentions several items, a laser strolls across them (and the camera follows) as the sentence unfolds.
- **Hand-drawn circles** — circling gestures draw themselves on with a slightly irregular pen stroke.

All of this is layered on the untouched PDF page.

---

## Notes & limitations

- **Cost / quota:** narration is one TTS synth per speech beat (~5–9 per page); simulations pre-generate one Gemini call per topic. There are no usage limits / billing built in yet — watch your Google Cloud quotas.
- **Connectivity:** `npx convex dev` and all AI features require outbound access to Convex (AWS) and Google Cloud. If auth / `fetch` calls hang, check VPN / firewall / network before assuming a code issue.
- **No auth:** there is no sign-in. Every visitor sees all generated lessons (attributed to one shared demo user). Set `DEMO=off` / `NEXT_PUBLIC_DEMO=off` to make a public deployment explore-only so visitors can't run up generation cost.

---

Built with Next.js 16, Convex, and Vertex AI.
