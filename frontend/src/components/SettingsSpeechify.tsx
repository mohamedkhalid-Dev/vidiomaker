"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_SPEECHIFY_VOICE,
  fetchSpeechifyStatus,
  readAdvanceOnAudioEnd,
  readNarrationAudioEnabled,
  readStoredSpeechifyVoice,
  storeAdvanceOnAudioEnd,
  storeNarrationAudioEnabled,
  storeSpeechifyVoice,
  synthesizeNarration,
} from "../lib/speechify";

const THEME = {
  background: "#000",
  text: "#B8B8B8",
  muted: "#808080",
  card: "#111",
  border: "#2A2A2A",
  button: "#1A1A1A",
  heading: "#D4D4D4",
} as const;

type SpeechifyStatus = Awaited<ReturnType<typeof fetchSpeechifyStatus>>;
type SpeechifyVoice = SpeechifyStatus["voices"][number];

const SAMPLE_TEXT = "This is your narration voice on Vidiomaker.";

/**
 * Speechify narration settings card (server-key status + voice choice).
 * The API key lives server-side only (`frontend/.env.local`:
 * SPEECHIFY_API_KEY) — this card only reads GET /api/speak status (no
 * secrets) and persists the voice + on/off choice in this browser.
 */
export default function SettingsSpeechify(): React.ReactElement {
  const [status, setStatus] = useState<SpeechifyStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [enabled, setEnabled] = useState<boolean>(() => {
    try {
      return readNarrationAudioEnabled();
    } catch {
      return false;
    }
  });
  const [voiceId, setVoiceId] = useState<string>(() => {
    try {
      return readStoredSpeechifyVoice() || DEFAULT_SPEECHIFY_VOICE;
    } catch {
      return DEFAULT_SPEECHIFY_VOICE;
    }
  });
  const [advanceOnAudioEnd, setAdvanceOnAudioEnd] = useState<boolean>(() => {
    try {
      return readAdvanceOnAudioEnd();
    } catch {
      return false;
    }
  });
  const [note, setNote] = useState<string | null>(null);
  const [sampleUrl, setSampleUrl] = useState<string | null>(null);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const sampleUrlRef = useRef<string | null>(null);

  const check = useCallback(async (signal?: AbortSignal) => {
    setChecking(true);
    try {
      const next = await fetchSpeechifyStatus(signal);
      if (signal?.aborted) return;
      setStatus(next);
    } catch {
      // fetchSpeechifyStatus never throws per contract; keep last status.
      if (!signal?.aborted) setStatus(null);
    } finally {
      if (!signal?.aborted) setChecking(false);
    }
  }, []);

  useEffect(() => {
    try {
      setEnabled(readNarrationAudioEnabled());
    } catch {
      // Storage unavailable — default stands.
    }
    try {
      const stored = readStoredSpeechifyVoice();
      if (stored) setVoiceId(stored);
    } catch {
      // Storage unavailable — default stands.
    }
    try {
      setAdvanceOnAudioEnd(readAdvanceOnAudioEnd());
    } catch {
      // Storage unavailable — default (off) stands.
    }
    const controller = new AbortController();
    void check(controller.signal);
    return () => controller.abort();
  }, [check]);

  // Revoke the sample object URL on unmount.
  useEffect(() => {
    return () => {
      if (sampleUrlRef.current) {
        URL.revokeObjectURL(sampleUrlRef.current);
        sampleUrlRef.current = null;
      }
    };
  }, []);

  const voiceOptions = useMemo<SpeechifyVoice[]>(() => {
    const options: SpeechifyVoice[] = [];
    const seen = new Set<string>();
    for (const voice of status?.voices ?? []) {
      if (!voice || typeof voice.id !== "string" || voice.id.length === 0) continue;
      if (seen.has(voice.id)) continue;
      seen.add(voice.id);
      options.push(voice);
    }
    if (voiceId && !seen.has(voiceId)) {
      seen.add(voiceId);
      options.push({ id: voiceId, label: voiceId });
    }
    const defaultVoice = status?.defaultVoice;
    if (defaultVoice && !seen.has(defaultVoice)) {
      options.push({ id: defaultVoice, label: defaultVoice });
    }
    return options;
  }, [status, voiceId]);

  function handleVoiceChange(next: string): void {
    if (!next) return;
    setVoiceId(next);
    try {
      storeSpeechifyVoice(next);
      setNote("Saved — this voice will be used for new narrations.");
    } catch {
      setNote("Using this voice for this session (could not save).");
    }
  }

  function handleEnabledChange(next: boolean): void {
    setEnabled(next);
    try {
      storeNarrationAudioEnabled(next);
      setNote(
        next
          ? "Saved — narration audio is on for new renders."
          : "Saved — narration audio is off; renders stay silent.",
      );
    } catch {
      setNote(
        next
          ? "Narration on for this session (could not save)."
          : "Narration off for this session (could not save).",
      );
    }
  }

  function handleAdvanceOnAudioEndChange(next: boolean): void {
    setAdvanceOnAudioEnd(next);
    try {
      storeAdvanceOnAudioEnd(next);
      setNote(
        next
          ? "Saved — each scene will stay on screen until its narration audio ends."
          : "Saved — scenes use their fixed set length again.",
      );
    } catch {
      setNote(
        next
          ? "Advance-on-audio-end on for this session (could not save)."
          : "Advance-on-audio-end off for this session (could not save).",
      );
    }
  }

  async function handleSample(): Promise<void> {
    if (sampleBusy) return;
    if (sampleUrlRef.current) {
      URL.revokeObjectURL(sampleUrlRef.current);
      sampleUrlRef.current = null;
      setSampleUrl(null);
    }
    setSampleBusy(true);
    setSampleError(null);
    try {
      const url = await synthesizeNarration(SAMPLE_TEXT, { voiceId });
      if (!url) {
        setSampleError(
          "Sample failed — check Speechify status above, then Recheck.",
        );
        return;
      }
      sampleUrlRef.current = url;
      setSampleUrl(url);
    } catch {
      setSampleError(
        "Sample failed — check Speechify status above, then Recheck.",
      );
    } finally {
      setSampleBusy(false);
    }
  }

  const configured = status?.configured === true;

  return (
    <section
      aria-label="Speechify narration voice settings"
      style={{
        background: THEME.background,
        color: THEME.text,
        border: `1px solid ${THEME.border}`,
        borderRadius: 12,
        padding: 16,
        width: "100%",
        maxWidth: 720,
      }}
    >
      <h2 style={{ color: THEME.heading, margin: "0 0 8px", fontSize: 20 }}>
        Voice narration{" "}
        <span
          role="status"
          aria-live="polite"
          style={{
            fontSize: 13,
            fontWeight: 400,
            border: `1px solid ${THEME.border}`,
            borderRadius: 999,
            padding: "2px 10px",
            marginLeft: 8,
            whiteSpace: "nowrap",
          }}
        >
          {checking
            ? "… Checking"
            : configured
              ? "● Ready"
              : status
                ? "○ Not configured"
                : "○ Unknown"}
        </span>
      </h2>
      <p style={{ color: THEME.muted, margin: "0 0 12px", fontSize: 14, lineHeight: 1.6 }} aria-live="polite">
        {checking
          ? "Checking server configuration…"
          : configured
            ? "Spoken narration will work when you render with narration on."
            : status
              ? "Add the server key below, then press Recheck. Renders still work silently."
              : "Could not check status — press Recheck."}
      </p>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <button
          type="button"
          onClick={() => void check()}
          disabled={checking}
          style={{
            minHeight: 44,
            padding: "10px 20px",
            borderRadius: 8,
            border: `1px solid ${THEME.border}`,
            background: THEME.button,
            color: THEME.heading,
            fontSize: 16,
            cursor: checking ? "not-allowed" : "pointer",
            opacity: checking ? 0.6 : 1,
          }}
        >
          {checking ? "Checking…" : "Recheck status"}
        </button>
        <button
          type="button"
          onClick={() => void handleSample()}
          disabled={sampleBusy}
          aria-label="Hear a sample of the selected narration voice"
          style={{
            minHeight: 44,
            padding: "10px 20px",
            borderRadius: 8,
            border: `1px solid ${THEME.border}`,
            background: THEME.button,
            color: THEME.heading,
            fontSize: 16,
            cursor: sampleBusy ? "not-allowed" : "pointer",
            opacity: sampleBusy ? 0.6 : 1,
          }}
        >
          {sampleBusy ? "Generating sample…" : "▶ Hear sample"}
        </button>
      </div>

      {sampleError ? (
        <p role="alert" style={{ color: "#D4A0A0", fontSize: 14 }}>{sampleError}</p>
      ) : null}
      {sampleUrl ? (
        <audio
          controls
          src={sampleUrl}
          aria-label="Sample narration audio"
          style={{ width: "100%", minHeight: 44, marginBottom: 8 }}
        />
      ) : null}

      <div
        style={{
          marginTop: 12,
          background: THEME.card,
          border: `1px solid ${THEME.border}`,
          borderRadius: 8,
          padding: "12px 14px",
          display: "grid",
          gap: 8,
        }}
      >
        <label
          htmlFor="speechify-narration-enabled"
          style={{
            minHeight: 44,
            display: "flex",
            alignItems: "center",
            gap: 10,
            cursor: "pointer",
            fontSize: 14,
            color: THEME.heading,
          }}
        >
          <input
            id="speechify-narration-enabled"
            type="checkbox"
            checked={enabled}
            onChange={(event) => handleEnabledChange(event.target.checked)}
            aria-label="Add spoken narration to renders"
            style={{ width: 20, height: 20, accentColor: "#D4D4D4", flexShrink: 0 }}
          />
          Add spoken narration to renders
        </label>
        <label
          htmlFor="speechify-advance-on-audio-end"
          style={{
            minHeight: 44,
            display: "flex",
            alignItems: "center",
            gap: 10,
            cursor: enabled ? "pointer" : "not-allowed",
            opacity: enabled ? 1 : 0.5,
            fontSize: 14,
            color: THEME.heading,
          }}
        >
          <input
            id="speechify-advance-on-audio-end"
            type="checkbox"
            checked={advanceOnAudioEnd}
            disabled={!enabled}
            onChange={(event) => handleAdvanceOnAudioEndChange(event.target.checked)}
            aria-label="Advance to the next scene when its narration audio ends"
            style={{ width: 20, height: 20, accentColor: "#D4D4D4", flexShrink: 0 }}
          />
          Advance to next scene when its audio ends
        </label>
        {enabled && advanceOnAudioEnd ? (
          <p style={{ color: THEME.muted, margin: 0, fontSize: 13, lineHeight: 1.5 }}>
            Each scene stays on screen until its narration finishes playing,
            then moves on — instead of the fixed seconds per scene. Scenes
            without audio keep their set length.
          </p>
        ) : null}
        <label htmlFor="speechify-voice" style={{ fontSize: 14, color: THEME.heading }}>
          Voice
        </label>
        <select
          id="speechify-voice"
          value={voiceId}
          onChange={(event) => handleVoiceChange(event.target.value)}
          aria-label="Narration voice"
          style={{
            width: "100%",
            minHeight: 44,
            padding: "8px 10px",
            borderRadius: 8,
            border: `1px solid ${THEME.border}`,
            background: THEME.background,
            color: THEME.text,
            fontSize: 16,
          }}
        >
          {voiceOptions.map((voice) => (
            <option key={voice.id} value={voice.id}>
              {voice.label}
              {voice.locale ? ` (${voice.locale})` : ""}
              {voice.gender ? ` — ${voice.gender}` : ""}
            </option>
          ))}
        </select>
        <p style={{ color: THEME.muted, margin: 0, fontSize: 13, lineHeight: 1.5 }}>
          Saved in this browser and used when you render with narration on.
          Hear a sample above before rendering.
        </p>
        {note ? (
          <p role="status" style={{ color: THEME.muted, margin: 0, fontSize: 13 }}>{note}</p>
        ) : null}
      </div>

      <details>
        <summary style={{ minHeight: 44, display: "inline-flex", alignItems: "center", cursor: "pointer", fontSize: 14 }}>
          Advanced setup (Speechify API key)
        </summary>

        <ol style={{ color: THEME.text, fontSize: 14, lineHeight: 1.7, margin: "0 0 12px", paddingLeft: 20 }}>
          <li>
            Get a key at{" "}
            <a
              href="https://platform.speechify.ai/api-keys"
              target="_blank"
              rel="noreferrer"
              style={{ color: THEME.heading, textDecoration: "underline" }}
            >
              platform.speechify.ai/api-keys
            </a>{" "}
            → create an API key → copy it.
          </li>
          <li>
            In <code>frontend/.env.local</code> add (server-only — never{" "}
            <code>NEXT_PUBLIC_</code>):
            <pre
              style={{
                background: THEME.card,
                border: `1px solid ${THEME.border}`,
                borderRadius: 8,
                padding: "10px 12px",
                overflowX: "auto",
                fontSize: 13,
                marginTop: 8,
              }}
            >
{`SPEECHIFY_API_KEY=your-speechify-api-key
SPEECHIFY_VOICE_ID=geffen_32`}
            </pre>
            <code>SPEECHIFY_VOICE_ID</code> is optional — it sets the server
            default voice (<code>geffen_32</code> if omitted).
          </li>
          <li>
            Restart (<code>npm run dev</code>) or redeploy on Vercel (add the
            same env vars in Project → Settings → Environment Variables).
          </li>
        </ol>
      </details>
    </section>
  );
}
