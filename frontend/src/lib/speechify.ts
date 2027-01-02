/**
 * Speechify narration (client core).
 *
 * Flow: each scene's narration text is sent to the same-origin server proxy
 * at POST /api/speak ({ text, voice_id?, language? }), which holds the
 * Speechify API key server-side in .env.local — this module NEVER holds,
 * sends, or hardcodes any API key. The proxy returns audio/mpeg bytes; we
 * wrap the Blob in an object URL and hand the index-aligned URLs to
 * lib/render.ts (`renderVideoClient` -> prepareSceneAudio()), which decodes
 * them with WebAudio and muxes each buffer into its scene window in the
 * MediaRecorder stream (best-effort: a failed/silent scene never kills the
 * render). Callers must revoke the object URLs after rendering via
 * revokeNarrationAudioUrls().
 *
 * XSS/plain-text note: narration is treated as PLAIN TEXT only. HTML tags
 * are stripped before synthesis (cleanNarrationText) and the text is never
 * injected into the DOM as markup — it is sent as a JSON string to /api/speak
 * and, for captions, drawn via Canvas fillText in render.ts. No
 * dangerouslySetInnerHTML path exists here.
 */

export const SPEECHIFY_VOICE_STORAGE_KEY = "vidiomaker.speechify_voice";
export const SPEECHIFY_NARRATION_STORAGE_KEY = "vidiomaker.narration_audio";
export const ADVANCE_ON_AUDIO_END_STORAGE_KEY = "vidiomaker.advance_on_audio_end";
export const DEFAULT_SPEECHIFY_VOICE = "geffen_32";
export const MAX_NARRATION_CHARS = 2000;

export interface SpeechifyVoiceOption {
  id: string;
  label: string;
  locale?: string;
  gender?: string;
}

export interface SpeechifyStatus {
  configured: boolean;
  defaultVoice: string;
  voices: SpeechifyVoiceOption[];
}

const VOICE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_AUDIO_CACHE_ENTRIES = 64;

/** Successful object URLs, keyed `${voiceId}|${language ?? ""}|${cleaned}`. */
const audioUrlCache = new Map<string, string>();

/* ------------------------------ storage ------------------------------ */

function readStorageKey(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageKey(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode) — caller keeps in-memory state.
  }
}

/** Normalize a voice id: trimmed + pattern-valid, else the default voice. */
function normalizeVoiceId(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_SPEECHIFY_VOICE;
  const trimmed = value.trim();
  return VOICE_ID_PATTERN.test(trimmed) ? trimmed : DEFAULT_SPEECHIFY_VOICE;
}

/* --------------------------- text cleaning --------------------------- */

/**
 * Strip HTML tags, collapse whitespace, trim, and cap at
 * MAX_NARRATION_CHARS. Pure — non-strings become "".
 */
export function cleanNarrationText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NARRATION_CHARS);
}

/* ------------------------- voice / opt-out state ------------------------ */

/** Stored voice id from localStorage, else DEFAULT_SPEECHIFY_VOICE. SSR-safe. */
export function readStoredSpeechifyVoice(): string {
  const stored = readStorageKey(SPEECHIFY_VOICE_STORAGE_KEY);
  return stored !== null && VOICE_ID_PATTERN.test(stored.trim())
    ? stored.trim()
    : DEFAULT_SPEECHIFY_VOICE;
}

/** Normalize, persist, and return the stored voice id. */
export function storeSpeechifyVoice(voiceId: string): string {
  const stored = normalizeVoiceId(voiceId);
  writeStorageKey(SPEECHIFY_VOICE_STORAGE_KEY, stored);
  return stored;
}

/** Narration-audio opt-out flag ("1"/"0"); defaults TRUE when unset. SSR-safe true. */
export function readNarrationAudioEnabled(): boolean {
  const stored = readStorageKey(SPEECHIFY_NARRATION_STORAGE_KEY);
  if (stored === "0") return false;
  // "1", unset, or any unexpected value → enabled (default true).
  return true;
}

/** Persist the narration-audio opt-out flag. */
export function storeNarrationAudioEnabled(enabled: boolean): void {
  writeStorageKey(SPEECHIFY_NARRATION_STORAGE_KEY, enabled ? "1" : "0");
}

/**
 * Advance-on-audio-end flag ("1"/"0"); defaults FALSE when unset — this is
 * an opt-in alternative to the fixed per-scene duration, so existing renders
 * keep their timing until the user turns it on. SSR-safe false.
 */
export function readAdvanceOnAudioEnd(): boolean {
  return readStorageKey(ADVANCE_ON_AUDIO_END_STORAGE_KEY) === "1";
}

/** Persist the advance-on-audio-end flag. */
export function storeAdvanceOnAudioEnd(enabled: boolean): void {
  writeStorageKey(ADVANCE_ON_AUDIO_END_STORAGE_KEY, enabled ? "1" : "0");
}

/* ------------------------------ status ------------------------------ */

function fallbackSpeechifyStatus(): SpeechifyStatus {
  return {
    configured: false,
    defaultVoice: readStoredSpeechifyVoice(),
    voices: [],
  };
}

function toVoiceOption(entry: unknown): SpeechifyVoiceOption | null {
  if (entry === null || typeof entry !== "object") return null;
  const row = entry as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  if (id.length === 0) return null;
  const label =
    typeof row.label === "string" && row.label.trim().length > 0
      ? row.label.trim()
      : id;
  const voice: SpeechifyVoiceOption = { id, label };
  if (typeof row.locale === "string" && row.locale.trim().length > 0) {
    voice.locale = row.locale.trim();
  }
  if (typeof row.gender === "string" && row.gender.trim().length > 0) {
    voice.gender = row.gender.trim();
  }
  return voice;
}

/**
 * GET /api/speak status ({ configured, defaultVoice, voices }). Never
 * throws: any failure (network, non-2xx, malformed payload) resolves to
 * { configured: false, defaultVoice: <stored voice>, voices: [] } so the
 * UI can render the narration controls disabled instead of crashing.
 */
export async function fetchSpeechifyStatus(
  signal?: AbortSignal,
): Promise<SpeechifyStatus> {
  try {
    const response = await fetch("/api/speak", {
      method: "GET",
      headers: { Accept: "application/json" },
      signal,
    });
    if (!response.ok) return fallbackSpeechifyStatus();
    const data: unknown = await response.json().catch(() => null);
    if (data === null || typeof data !== "object") {
      return fallbackSpeechifyStatus();
    }
    const row = data as Record<string, unknown>;
    const voices: SpeechifyVoiceOption[] = [];
    if (Array.isArray(row.voices)) {
      for (const entry of row.voices) {
        const voice = toVoiceOption(entry);
        if (voice) voices.push(voice);
      }
    }
    const defaultVoice =
      typeof row.defaultVoice === "string" &&
      VOICE_ID_PATTERN.test(row.defaultVoice.trim())
        ? row.defaultVoice.trim()
        : readStoredSpeechifyVoice();
    return {
      configured: row.configured === true,
      defaultVoice,
      voices,
    };
  } catch {
    return fallbackSpeechifyStatus();
  }
}

/* ---------------------------- synthesis ---------------------------- */

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || /abort/i.test(error.message))
  );
}

function warnSynthesisFailed(cleaned: string, detail: string): void {
  // Scene text truncated; no secrets are involved (the key is server-only).
  // eslint-disable-next-line no-console
  console.warn(`[speechify] narration synthesis failed (${detail}):`, cleaned.slice(0, 80));
}

function cacheAudioUrl(key: string, url: string): void {
  // Refresh recency on re-insert, then evict oldest entries past the cap.
  audioUrlCache.delete(key);
  audioUrlCache.set(key, url);
  while (audioUrlCache.size > MAX_AUDIO_CACHE_ENTRIES) {
    const oldest = audioUrlCache.keys().next().value;
    if (oldest === undefined) break;
    audioUrlCache.delete(oldest);
  }
}

/**
 * Synthesize one narration line via POST /api/speak and return an object
 * URL for the MP3 bytes. Resolves null on empty text or any failure
 * (silent scene — never throws, never kills a render). Successful URLs
 * are cached (cap ~64, oldest evicted) keyed by voice|language|text.
 */
export async function synthesizeNarration(
  text: string,
  options?: { voiceId?: string; language?: string; signal?: AbortSignal },
): Promise<string | null> {
  const cleaned = cleanNarrationText(text);
  if (cleaned.length === 0) return null;
  if (options?.signal?.aborted) return null;

  const voiceId = normalizeVoiceId(
    options?.voiceId ?? readStoredSpeechifyVoice(),
  );
  const language =
    typeof options?.language === "string" && options.language.trim().length > 0
      ? options.language.trim()
      : undefined;

  const cacheKey = `${voiceId}|${language ?? ""}|${cleaned}`;
  const cached = audioUrlCache.get(cacheKey);
  if (cached !== undefined) {
    // Refresh recency so hot entries survive eviction.
    audioUrlCache.delete(cacheKey);
    audioUrlCache.set(cacheKey, cached);
    return cached;
  }

  try {
    const response = await fetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: cleaned, voice_id: voiceId, language }),
      signal: options?.signal,
    });
    if (!response.ok) {
      warnSynthesisFailed(cleaned, `status ${response.status}`);
      return null;
    }
    const rawBlob = await response.blob();
    let responseType = "";
    try {
      responseType =
        response.headers?.get?.("content-type")?.split(";")[0]?.trim() ?? "";
    } catch {
      responseType = "";
    }
    const blobType = rawBlob.type || responseType || "audio/mpeg";
    const blob =
      blobType === rawBlob.type
        ? rawBlob
        : new Blob([rawBlob], { type: blobType });
    const url = URL.createObjectURL(blob);
    cacheAudioUrl(cacheKey, url);
    return url;
  } catch (error) {
    if (options?.signal?.aborted || isAbortError(error)) return null;
    warnSynthesisFailed(
      cleaned,
      error instanceof Error ? error.message : "network error",
    );
    return null;
  }
}

/**
 * Synthesize narrations for all scenes SEQUENTIALLY (avoids 429
 * concurrency limits), index-aligned with the input. Empty narration and
 * per-scene failures resolve to null without extra requests; an abort
 * fills the remaining entries with nulls. `onProgress(done, total)` fires
 * after each scene.
 */
export async function synthesizeSceneNarrations(
  scenes: ReadonlyArray<{ narration?: string | null }>,
  options?: {
    voiceId?: string;
    language?: string;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<(string | null)[]> {
  const total = scenes.length;
  const results: (string | null)[] = [];
  for (let index = 0; index < total; index += 1) {
    let url: string | null = null;
    if (!options?.signal?.aborted) {
      const cleaned = cleanNarrationText(scenes[index]?.narration);
      if (cleaned.length > 0) {
        url = await synthesizeNarration(cleaned, {
          voiceId: options?.voiceId,
          language: options?.language,
          signal: options?.signal,
        });
      }
    }
    results.push(url);
    options?.onProgress?.(index + 1, total);
  }
  return results;
}

/**
 * Revoke object URLs created for narration audio and drop any cache
 * entries pointing at them. Null/undefined/empty entries are skipped.
 */
export function revokeNarrationAudioUrls(
  urls: ReadonlyArray<string | null | undefined>,
): void {
  for (const url of urls) {
    if (typeof url !== "string" || url.length === 0) continue;
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Already revoked / non-object URL — ignore.
    }
    for (const [key, cachedUrl] of audioUrlCache) {
      if (cachedUrl === url) audioUrlCache.delete(key);
    }
  }
}
