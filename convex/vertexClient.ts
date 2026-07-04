"use node";

import { GoogleAuth, type JWTInput } from "google-auth-library";
import path from "node:path";
import fs from "node:fs";

// ---------------------------------------------------------------------
// Vertex AI client (service-account authenticated).
//
// Loads credentials from one of (in order):
//   1) GOOGLE_APPLICATION_CREDENTIALS_JSON  (full JSON inline — preferred for Convex)
//   2) GOOGLE_APPLICATION_CREDENTIALS       (path to a .json on disk — local dev)
//
// Convex actions run in a sandbox without your local files, so for deployment
// you MUST set the inline JSON variant via:
//   npx convex env set GOOGLE_APPLICATION_CREDENTIALS_JSON "$(cat ./gcp-service-account.json)"
// ---------------------------------------------------------------------

let cachedAuth: GoogleAuth | null = null;

function loadCredentialsJson(): Record<string, unknown> {
  const inline = process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON;
  if (inline && inline.trim().startsWith("{")) {
    try {
      return JSON.parse(inline);
    } catch {
      throw new Error(
        "GOOGLE_APPLICATION_CREDENTIALS_JSON is set but is not valid JSON.",
      );
    }
  }
  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (credPath) {
    const abs = path.isAbsolute(credPath)
      ? credPath
      : path.resolve(process.cwd(), credPath);
    if (fs.existsSync(abs)) {
      return JSON.parse(fs.readFileSync(abs, "utf-8"));
    }
  }
  throw new Error(
    "No Google service-account credentials found. Set GOOGLE_APPLICATION_CREDENTIALS_JSON (inline) " +
      "or GOOGLE_APPLICATION_CREDENTIALS (file path).",
  );
}

export function getAuth(): GoogleAuth {
  if (cachedAuth) return cachedAuth;
  const credentials = loadCredentialsJson() as unknown as JWTInput;
  cachedAuth = new GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/cloud-platform"],
  });
  return cachedAuth;
}

export function getProjectId(): string {
  const fromEnv = process.env.GCP_PROJECT_ID;
  if (fromEnv) return fromEnv;
  try {
    const creds = loadCredentialsJson();
    if (typeof creds.project_id === "string") return creds.project_id;
  } catch {
    /* ignore */
  }
  throw new Error("GCP_PROJECT_ID is not set");
}

export function getLocation(): string {
  return process.env.GCP_LOCATION || "global";
}

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL || "gemini-3.5-flash";
}

export function getGeminiTtsModel(): string {
  return process.env.GEMINI_TTS_MODEL || "gemini-3.1-flash-tts-preview";
}

export function getTtsVoice(): string {
  return process.env.GEMINI_TTS_VOICE || "Kore";
}

export async function getAccessToken(): Promise<string> {
  const auth = getAuth();
  const client = await auth.getClient();
  const tokenResponse = await client.getAccessToken();
  const token =
    typeof tokenResponse === "string" ? tokenResponse : tokenResponse.token;
  if (!token) throw new Error("Failed to obtain Google access token");
  return token;
}

// ---------------------------------------------------------------------
// Generic Vertex AI generateContent call (multimodal: text + image parts).
// ---------------------------------------------------------------------
export interface GenerateContentPart {
  text?: string;
  inlineData?: { mimeType: string; data: string }; // data is base64 string
}

export interface GenerateContentOptions {
  model?: string;
  parts: GenerateContentPart[];
  temperature?: number;
  responseMimeType?: "application/json" | "text/plain";
  responseSchema?: unknown;
  maxOutputTokens?: number;
}

export interface GenerateContentResult {
  text: string;
  raw: unknown;
}

export async function generateContent(
  opts: GenerateContentOptions,
): Promise<GenerateContentResult> {
  const projectId = getProjectId();
  const location = getLocation();
  const model = opts.model ?? getGeminiModel();
  const token = await getAccessToken();

  const url = vertexGenerateContentUrl(projectId, location, model);

  const body = {
    contents: [
      {
        role: "user",
        parts: opts.parts,
      },
    ],
    generationConfig: {
      temperature: opts.temperature ?? 0.4,
      maxOutputTokens: opts.maxOutputTokens ?? 65536,
      responseMimeType: opts.responseMimeType ?? "text/plain",
      ...(opts.responseSchema ? { responseSchema: opts.responseSchema } : {}),
    },
  };

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `Vertex AI generateContent failed: ${res.status} ${res.statusText} -- ${errText}`,
    );
  }

  const json = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
  };
  const text =
    json.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? "")
      .join("") ?? "";
  if (!text.trim()) {
    const reason = json.candidates?.[0]?.finishReason;
    const tokenLimit = opts.maxOutputTokens ?? 65536;
    throw new Error(
      `Vertex AI generateContent returned no text${
        reason ? ` (finishReason: ${reason}, maxOutputTokens: ${tokenLimit})` : ""
      }.`,
    );
  }
  return { text, raw: json };
}

// ---------------------------------------------------------------------
// Gemini TTS (preview) — produces PCM audio.
// We wrap the PCM bytes into a WAV container so browsers can play it directly.
// ---------------------------------------------------------------------
export interface SynthesizeSpeechOptions {
  text: string;
  voice?: string;
  model?: string;
}

export interface SynthesizeSpeechResult {
  wavBuffer: Uint8Array;
  durationSeconds: number;
  sampleRate: number;
}

export async function synthesizeSpeech(
  opts: SynthesizeSpeechOptions,
): Promise<SynthesizeSpeechResult> {
  const projectId = getProjectId();
  const location = getLocation();
  const model = opts.model ?? getGeminiTtsModel();
  const voice = opts.voice ?? getTtsVoice();
  const token = await getAccessToken();

  const url = vertexGenerateContentUrl(projectId, location, model);

  const body = {
    contents: [
      {
        role: "user",
        parts: [{ text: opts.text }],
      },
    ],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: voice },
        },
      },
    },
  };

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `Vertex AI TTS failed: ${res.status} ${res.statusText} -- ${errText}`,
    );
  }

  const json = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          inlineData?: { mimeType?: string; data?: string };
        }>;
      };
    }>;
  };

  const part = json.candidates?.[0]?.content?.parts?.find(
    (p) => p.inlineData?.data,
  );
  if (!part?.inlineData?.data) {
    throw new Error("TTS response contained no audio data");
  }
  const pcmBase64 = part.inlineData.data;
  const mimeType = part.inlineData.mimeType ?? "audio/pcm;rate=24000";
  const sampleRate = parsePcmRate(mimeType);

  const pcmBytes = applyPcmGain(base64ToBytes(pcmBase64), getTtsGain());
  const wavBuffer = pcmToWav(pcmBytes, sampleRate);
  const durationSeconds = pcmBytes.byteLength / 2 / sampleRate; // 16-bit mono
  return { wavBuffer, durationSeconds, sampleRate };
}

function parsePcmRate(mimeType: string): number {
  // e.g. "audio/pcm;rate=24000"
  const m = mimeType.match(/rate=(\d+)/);
  return m ? Number(m[1]) : 24000;
}

function base64ToBytes(b64: string): Uint8Array {
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function getTtsGain(): number {
  const configured = Number(process.env.TTS_GAIN ?? "1.8");
  if (!Number.isFinite(configured)) return 1.8;
  return Math.min(Math.max(configured, 1), 3);
}

function applyPcmGain(pcm: Uint8Array, gain: number): Uint8Array {
  if (Math.abs(gain - 1) < 0.001) return pcm;
  const out = new Uint8Array(pcm.byteLength);
  const input = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const output = new DataView(out.buffer);
  for (let offset = 0; offset + 1 < pcm.byteLength; offset += 2) {
    const sample = input.getInt16(offset, true);
    const boosted = Math.round(sample * gain);
    output.setInt16(offset, Math.min(32767, Math.max(-32768, boosted)), true);
  }
  return out;
}

// Wrap raw 16-bit PCM mono into a minimal WAV container.
function pcmToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcm.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // "RIFF" chunk
  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, "WAVE");
  // "fmt " sub-chunk
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true); // sub-chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  // "data" sub-chunk
  writeString(view, 36, "data");
  view.setUint32(40, dataSize, true);

  new Uint8Array(buffer, 44).set(pcm);
  return new Uint8Array(buffer);
}

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

function vertexGenerateContentUrl(
  projectId: string,
  location: string,
  model: string,
) {
  const host =
    location === "global"
      ? "aiplatform.googleapis.com"
      : `${location}-aiplatform.googleapis.com`;
  const modelPath = [
    "projects",
    projectId,
    "locations",
    location,
    "publishers",
    "google",
    "models",
    model,
  ]
    .map(encodeURIComponent)
    .join("/");

  return `https://${host}/v1/${modelPath}:generateContent`;
}
