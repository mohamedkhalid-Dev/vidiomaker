/**
 * Vidiomaker — same-origin Speechify text-to-speech proxy.
 *
 * Why a proxy: Speechify needs `SPEECHIFY_API_KEY`, which must NEVER
 * ship to the browser. The frontend POSTs here; this route calls
 * `POST https://api.speechify.ai/v1/audio/speech` server-side and
 * streams MP3 bytes back.
 *
 * - POST { text?|input?, voice_id?, language? } → audio/mpeg bytes.
 * - GET → { configured, defaultVoice, model, voices[] } status for the
 *   UI (no secrets; voices mapped from upstream GET /v1/voices).
 */

import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MODEL = "simba-3.5";
const SPEECHIFY_API_BASE = "https://api.speechify.ai/v1";
const SPEECHIFY_VERSION = "2026-09-30";
const DEFAULT_VOICE_ID = "geffen_32";

const MAX_TEXT_LENGTH = 2000;
const MAX_VOICE_ID_LENGTH = 128;
const VOICE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const SPEECH_TIMEOUT_MS = 55_000;
const VOICES_TIMEOUT_MS = 15_000;
const VOICES_CACHE_TTL_MS = 10 * 60 * 1000;

type VoiceSummary = {
  id: string;
  label: string;
  locale: string;
  gender: string;
};

function getApiKey(): string {
  return (process.env.SPEECHIFY_API_KEY ?? "").trim();
}

function configured(): boolean {
  return getApiKey().length > 0;
}

function getDefaultVoice(): string {
  const override = (process.env.SPEECHIFY_VOICE_ID ?? "").trim();
  return override.length > 0 ? override : DEFAULT_VOICE_ID;
}

function missingConfigResponse(): NextResponse {
  return NextResponse.json(
    {
      message:
        "Speechify voice is not configured. Add SPEECHIFY_API_KEY to frontend/.env.local (server-only, never NEXT_PUBLIC_), then restart. Get a key at platform.speechify.ai/api-keys.",
    },
    { status: 422 }
  );
}

/** Strip HTML tags, collapse whitespace, trim — keeps narration XSS-safe. */
function sanitizeText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Remove any accidental API-key substring from upstream-derived text. */
function scrubSecret(text: string): string {
  const key = getApiKey();
  if (!key) return text;
  return text.split(key).join("[redacted]");
}

function speechifyHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Speechify-Version": SPEECHIFY_VERSION,
    "Content-Type": "application/json",
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// --- Voices cache (in-memory, 10 min) ------------------------------------

let voicesCache: { expiresAt: number; voices: VoiceSummary[] } | null = null;

function mapVoice(raw: unknown): VoiceSummary | null {
  if (raw === null || typeof raw !== "object") return null;
  const voice = raw as Record<string, unknown>;
  const id = typeof voice.id === "string" ? voice.id.trim() : "";
  if (!id) return null;
  const label =
    typeof voice.display_name === "string" && voice.display_name.trim()
      ? voice.display_name.trim()
      : id;
  return {
    id,
    label,
    locale: typeof voice.locale === "string" ? voice.locale.trim() : "",
    gender: typeof voice.gender === "string" ? voice.gender.trim() : "",
  };
}

async function fetchVoices(apiKey: string): Promise<VoiceSummary[]> {
  if (voicesCache && voicesCache.expiresAt > Date.now()) {
    return voicesCache.voices;
  }
  try {
    const upstream = await fetchWithTimeout(
      `${SPEECHIFY_API_BASE}/voices`,
      {
        method: "GET",
        headers: speechifyHeaders(apiKey),
      },
      VOICES_TIMEOUT_MS
    );
    if (!upstream.ok) return [];
    const payload = (await upstream.json()) as { voices?: unknown };
    const voices = Array.isArray(payload.voices)
      ? payload.voices
          .map(mapVoice)
          .filter((v): v is VoiceSummary => v !== null)
      : [];
    voicesCache = { expiresAt: Date.now() + VOICES_CACHE_TTL_MS, voices };
    return voices;
  } catch {
    return [];
  }
}

/** Status probe for the UI (never leaks secrets, never calls upstream when unconfigured). */
export async function GET(): Promise<NextResponse> {
  const isConfigured = configured();
  const voices = isConfigured ? await fetchVoices(getApiKey()) : [];
  return NextResponse.json({
    configured: isConfigured,
    defaultVoice: getDefaultVoice(),
    model: MODEL,
    voices,
  });
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = Buffer.from(base64, "base64");
  return new Uint8Array(binary);
}

type UpstreamError = { message: string; requestId: string };

async function readUpstreamError(res: Response): Promise<UpstreamError> {
  let message = "";
  let requestId = "";
  try {
    const payload = (await res.clone().json()) as {
      error?: { code?: unknown; message?: unknown };
      request_id?: unknown;
    };
    if (typeof payload?.error?.message === "string") {
      message = sanitizeText(payload.error.message).slice(0, 300);
    }
    if (typeof payload?.request_id === "string") {
      requestId = payload.request_id.trim().slice(0, 100);
    }
  } catch {
    // Non-JSON upstream error body — message stays empty.
  }
  return { message: scrubSecret(message), requestId: scrubSecret(requestId) };
}

export async function POST(req: Request): Promise<NextResponse> {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { message: "Invalid JSON body. Send { text, voice_id? }." },
      { status: 422 }
    );
  }

  const text = sanitizeText(body.text ?? body.input);
  if (text.length === 0) {
    return NextResponse.json(
      { message: "Please write the narration text first." },
      { status: 422 }
    );
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return NextResponse.json(
      {
        message:
          "Narration is too long (max 2000 characters). Split it into shorter chunks and try again.",
      },
      { status: 422 }
    );
  }

  let voiceId = getDefaultVoice();
  if (body.voice_id !== undefined && body.voice_id !== null) {
    if (typeof body.voice_id !== "string") {
      return NextResponse.json(
        { message: "Invalid voice_id. Pick a voice from the list, then retry." },
        { status: 422 }
      );
    }
    const clean = body.voice_id.trim();
    if (clean.length > 0) {
      if (clean.length > MAX_VOICE_ID_LENGTH || !VOICE_ID_PATTERN.test(clean)) {
        return NextResponse.json(
          { message: "Invalid voice_id. Pick a voice from the list, then retry." },
          { status: 422 }
        );
      }
      voiceId = clean;
    }
  }

  if (!configured()) {
    return missingConfigResponse();
  }
  const apiKey = getApiKey();

  let upstream: Response;
  try {
    upstream = await fetchWithTimeout(
      `${SPEECHIFY_API_BASE}/audio/speech`,
      {
        method: "POST",
        headers: speechifyHeaders(apiKey),
        body: JSON.stringify({
          input: text,
          voice_id: voiceId,
          audio_format: "mp3",
          model: MODEL,
          // Optional language hint (e.g. "en-US"); invalid shapes are dropped
          // so the voice's own locale decides (upstream default).
          ...(typeof body.language === "string" &&
          /^[a-z]{2}(-[A-Za-z]{2})?$/.test(body.language.trim())
            ? { language: body.language.trim() }
            : {}),
        }),
      },
      SPEECH_TIMEOUT_MS
    );
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
    return NextResponse.json(
      {
        message: isTimeout
          ? "Could not reach Speechify — the request timed out. Check your connection, then retry."
          : "Could not reach Speechify. Check your connection, then retry.",
      },
      { status: 502 }
    );
  }

  if (!upstream.ok) {
    const { message, requestId } = await readUpstreamError(upstream);
    const suffix = requestId ? ` (request_id: ${requestId})` : "";
    const retryAfter = upstream.headers.get("retry-after");

    if (upstream.status === 401) {
      return NextResponse.json(
        {
          message: `Speechify API key invalid (401). Update SPEECHIFY_API_KEY in frontend/.env.local (server-only), then restart.${suffix}`,
        },
        { status: 502 }
      );
    }
    if (upstream.status === 402) {
      return NextResponse.json(
        {
          message: `Speechify is out of credit (402). Add credit at platform.speechify.ai, then retry.${suffix}${message ? ` (${message})` : ""}`,
        },
        { status: 502 }
      );
    }
    if (upstream.status === 429) {
      return NextResponse.json(
        {
          message: `Speechify is busy (429). Wait a moment, then retry.${suffix}`,
        },
        {
          status: 429,
          headers: retryAfter ? { "Retry-After": retryAfter } : undefined,
        }
      );
    }
    if (upstream.status === 400) {
      return NextResponse.json(
        {
          message:
            (message
              ? `Speechify rejected this request (400): ${message}`
              : "Speechify rejected this request (400). Check the narration text and voice, then retry.") +
            suffix,
        },
        { status: 502 }
      );
    }
    return NextResponse.json(
      {
        message: `Speechify failed (${upstream.status}). Please retry.${suffix}${message ? ` (${message})` : ""}`,
      },
      { status: 502 }
    );
  }

  let audioData = "";
  try {
    const payload = (await upstream.json()) as { audio_data?: unknown };
    audioData = typeof payload.audio_data === "string" ? payload.audio_data : "";
  } catch {
    return NextResponse.json(
      { message: "Speechify returned an unreadable response. Please retry." },
      { status: 502 }
    );
  }
  if (!audioData) {
    return NextResponse.json(
      { message: "Speechify returned an empty audio response. Please retry." },
      { status: 502 }
    );
  }

  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(audioData);
  } catch {
    return NextResponse.json(
      { message: "Speechify returned an unreadable audio response. Please retry." },
      { status: 502 }
    );
  }
  if (bytes.byteLength === 0) {
    return NextResponse.json(
      { message: "Speechify returned an empty audio response. Please retry." },
      { status: 502 }
    );
  }
  // NextResponse expects BodyInit — copy into a fresh ArrayBuffer (byteOffset-safe).
  const bodyBytes = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
  return new NextResponse(bodyBytes, {
    status: 200,
    headers: {
      "Content-Type": "audio/mpeg",
      "Cache-Control": "no-store",
    },
  });
}
