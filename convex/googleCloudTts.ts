"use node";

import { getAccessToken } from "./vertexClient";

const DEFAULT_LANGUAGE = "en-US";
// Chirp 3 HD is Google's most natural voice family. It accepts plain text
// only — no SSML, no <mark> timepoints — which is exactly why the lesson
// pipeline synthesizes one clip per speech action and derives timing from
// each clip instead of SSML marks. Each beat owning its own clip is what
// makes highlight/narration sync drift-proof.
const DEFAULT_VOICE = "en-US-Chirp3-HD-Achernar";
const DEFAULT_AUDIO_ENCODING = "MP3";
// Rough speaking rate, used only to size the scrubber/timeline. Real playback
// advances on the audio element's "ended" event, so this estimate never
// affects sync — only the cosmetic time readout before a clip has loaded.
const WORDS_PER_SECOND = 2.6;

export interface CloudTtsOptions {
  text: string;
  voice?: string;
  languageCode?: string;
  audioEncoding?: string;
}

export interface CloudTtsResult {
  audioBytes: Uint8Array;
  mimeType: string;
  durationSeconds: number;
  voice: string;
  provider: "google-cloud-tts";
}

export function isCloudTtsEnabled(): boolean {
  return /^true$/i.test(process.env.GOOGLE_CLOUD_TTS_ENABLED ?? "");
}

// Synthesize a single plain-text clip with Google Cloud Text-to-Speech.
// One call per speech action; no SSML and no mark timepoints.
export async function synthesizeCloudTts(
  opts: CloudTtsOptions,
): Promise<CloudTtsResult> {
  const text = opts.text.trim();
  if (!text) {
    throw new Error("Cannot synthesize Cloud TTS audio without text.");
  }

  const voice = opts.voice ?? process.env.GOOGLE_CLOUD_TTS_VOICE ?? DEFAULT_VOICE;
  const languageCode =
    opts.languageCode ?? process.env.GOOGLE_CLOUD_TTS_LANGUAGE ?? DEFAULT_LANGUAGE;
  const audioEncoding =
    opts.audioEncoding ??
    process.env.GOOGLE_CLOUD_TTS_AUDIO_ENCODING ??
    DEFAULT_AUDIO_ENCODING;
  const token = await getAccessToken();

  const body = {
    input: { text },
    voice: {
      languageCode,
      name: voice,
    },
    audioConfig: {
      audioEncoding,
      volumeGainDb: getCloudTtsVolumeGainDb(),
    },
  };

  const res = await fetch(
    "https://texttospeech.googleapis.com/v1/text:synthesize",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `Google Cloud TTS failed: ${res.status} ${res.statusText} -- ${errText}`,
    );
  }

  const json = (await res.json()) as { audioContent?: string };
  if (!json.audioContent) {
    throw new Error("Google Cloud TTS response contained no audioContent.");
  }

  const audioBytes = base64ToBytes(json.audioContent);
  return {
    audioBytes,
    mimeType: mimeTypeForEncoding(audioEncoding),
    durationSeconds: estimateDurationSeconds(text),
    voice,
    provider: "google-cloud-tts",
  };
}

function estimateDurationSeconds(text: string): number {
  return Math.max(1.5, countWords(text) / WORDS_PER_SECOND + 0.6);
}

function countWords(text: string): number {
  const words = text.trim().match(/\S+/g);
  return Math.max(1, words?.length ?? 1);
}

function base64ToBytes(b64: string): Uint8Array {
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function mimeTypeForEncoding(audioEncoding: string): string {
  switch (audioEncoding.toUpperCase()) {
    case "LINEAR16":
      return "audio/wav";
    case "OGG_OPUS":
      return "audio/ogg";
    case "MULAW":
      return "audio/basic";
    case "MP3":
    default:
      return "audio/mpeg";
  }
}

function getCloudTtsVolumeGainDb(): number {
  const configured = Number(process.env.GOOGLE_CLOUD_TTS_VOLUME_GAIN_DB ?? "4");
  if (!Number.isFinite(configured)) return 4;
  return Math.min(Math.max(configured, -6), 12);
}
