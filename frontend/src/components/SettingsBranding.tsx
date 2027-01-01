"use client";

import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_CAPTION_COLOR,
  fileToLogoDataUrl,
  isValidCaptionColor,
  loadBrandingSettings,
  normalizeCaptionColor,
  saveCaptionColor,
  saveLogoDataUrl,
} from "../lib/branding";

const THEME = {
  background: "#000",
  text: "#B8B8B8",
  muted: "#808080",
  card: "#111",
  border: "#2A2A2A",
  button: "#1A1A1A",
  heading: "#D4D4D4",
  error: "#FF7A70",
} as const;

const CAPTION_PRESETS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "White", value: "#FFFFFF" },
  { label: "Yellow", value: "#FFD60A" },
  { label: "Black", value: "#000000" },
  { label: "Red", value: "#FF3B30" },
];

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Settings island: caption font color burned into videos + a logo shown at
 * the top-right of the first scene image. Both persist to localStorage via
 * lib/branding.ts and apply immediately (no Save button needed).
 */
export default function SettingsBranding(): React.ReactElement {
  const [captionColor, setCaptionColor] = useState<string>(DEFAULT_CAPTION_COLOR);
  const [hexInput, setHexInput] = useState<string>(DEFAULT_CAPTION_COLOR);
  const [hexError, setHexError] = useState<string | null>(null);
  const [logoDataUrl, setLogoDataUrl] = useState<string | null>(null);
  const [logoName, setLogoName] = useState<string | null>(null);
  const [logoSize, setLogoSize] = useState<number | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [isDraggingLogo, setIsDraggingLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  // Hydrate from localStorage on mount (avoids SSR mismatch).
  useEffect(() => {
    const stored = loadBrandingSettings();
    setCaptionColor(stored.captionColor);
    setHexInput(stored.captionColor);
    setLogoDataUrl(stored.logoDataUrl);
  }, []);

  // Preview follows a valid hex value as typed, even before it is committed.
  const previewColor = isValidCaptionColor(hexInput)
    ? normalizeCaptionColor(hexInput)
    : captionColor;

  function applyCaptionColor(raw: string): void {
    const normalized = saveCaptionColor(raw);
    setCaptionColor(normalized);
    setHexInput(normalized);
    setHexError(null);
    setNote("Caption color saved in this browser.");
  }

  function commitHexInput(): void {
    const trimmed = hexInput.trim();
    if (trimmed.length === 0) {
      setHexError("Enter a hex color like #FFFFFF or #FFF.");
      return;
    }
    if (!isValidCaptionColor(trimmed)) {
      // Keep the typed text visible so the user can fix it; nothing is saved.
      setHexError("That is not a valid hex color — use #RGB or #RRGGBB, e.g. #FFD60A.");
      return;
    }
    applyCaptionColor(trimmed);
  }

  async function handleLogoFile(file: File | null | undefined): Promise<void> {
    if (!file) return;
    try {
      const dataUrl = await fileToLogoDataUrl(file);
      saveLogoDataUrl(dataUrl);
      setLogoDataUrl(dataUrl);
      setLogoName(file.name);
      setLogoSize(file.size);
      setLogoError(null);
      setNote("Logo saved in this browser.");
    } catch (err) {
      setLogoError(
        err instanceof Error
          ? err.message
          : "Could not use that logo. Please try a PNG, JPG, WebP or SVG image under 2MB.",
      );
    } finally {
      // Allow re-selecting the same file after an error.
      if (logoInputRef.current) logoInputRef.current.value = "";
    }
  }

  function handleRemoveLogo(): void {
    saveLogoDataUrl(null);
    setLogoDataUrl(null);
    setLogoName(null);
    setLogoSize(null);
    setLogoError(null);
    setNote("Logo removed.");
  }

  const fieldStyle: React.CSSProperties = {
    minHeight: 44,
    padding: "10px 12px",
    borderRadius: 8,
    border: `1px solid ${THEME.border}`,
    background: THEME.card,
    color: THEME.text,
    fontSize: 16,
    boxSizing: "border-box",
  };

  const buttonStyle: React.CSSProperties = {
    minHeight: 44,
    minWidth: 44,
    padding: "10px 20px",
    borderRadius: 8,
    border: `1px solid ${THEME.border}`,
    background: THEME.button,
    color: THEME.heading,
    fontSize: 16,
    cursor: "pointer",
  };

  const subheadingStyle: React.CSSProperties = {
    color: THEME.heading,
    margin: 0,
    fontSize: 16,
  };

  const helpStyle: React.CSSProperties = {
    color: THEME.muted,
    fontSize: 13,
    margin: "8px 0 0",
    lineHeight: 1.5,
  };

  return (
    <section
      aria-label="Branding settings"
      style={{
        background: THEME.background,
        color: THEME.text,
        border: `1px solid ${THEME.border}`,
        borderRadius: 12,
        padding: 16,
        width: "100%",
        maxWidth: 720,
        display: "grid",
        gap: 20,
      }}
    >
      <div style={{ display: "grid", gap: 12 }}>
        <h3 style={subheadingStyle}>Caption font color</h3>
        <p style={{ color: THEME.muted, margin: 0, fontSize: 14, lineHeight: 1.5 }}>
          This color is burned into the captions on your videos. Changes save
          immediately.
        </p>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <label htmlFor="branding-caption-color" style={{ fontSize: 14 }}>
            Color
          </label>
          <input
            id="branding-caption-color"
            type="color"
            value={captionColor}
            onChange={(event) => applyCaptionColor(event.target.value)}
            aria-label="Caption font color picker"
            style={{
              width: 56,
              height: 44,
              minHeight: 44,
              padding: 4,
              borderRadius: 8,
              border: `1px solid ${THEME.border}`,
              background: THEME.card,
              cursor: "pointer",
            }}
          />
          <input
            id="branding-caption-hex"
            type="text"
            value={hexInput}
            onChange={(event) => {
              setHexInput(event.target.value);
              setHexError(null);
            }}
            onBlur={commitHexInput}
            onKeyDown={(event) => {
              if (event.key === "Enter") commitHexInput();
            }}
            placeholder="#FFFFFF"
            autoComplete="off"
            spellCheck={false}
            aria-label="Caption font color, hex value"
            aria-describedby={hexError ? "branding-caption-hex-error" : undefined}
            aria-invalid={hexError ? true : undefined}
            style={{ ...fieldStyle, flex: "1 1 140px" }}
          />
          <button type="button" onClick={commitHexInput} style={buttonStyle}>
            Apply hex
          </button>
        </div>
        {hexError ? (
          <p
            id="branding-caption-hex-error"
            role="alert"
            style={{ color: THEME.error, fontSize: 14, margin: 0, lineHeight: 1.5 }}
          >
            {hexError}
          </p>
        ) : null}

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {CAPTION_PRESETS.map((preset) => (
            <button
              key={preset.value}
              type="button"
              onClick={() => applyCaptionColor(preset.value)}
              aria-label={`Use ${preset.label} caption color (${preset.value})`}
              aria-pressed={captionColor === preset.value}
              title={`${preset.label} ${preset.value}`}
              style={{
                width: 44,
                height: 44,
                minHeight: 44,
                minWidth: 44,
                padding: 0,
                borderRadius: 8,
                border: `1px solid ${THEME.border}`,
                background: preset.value,
                cursor: "pointer",
                outline:
                  captionColor === preset.value ? `2px solid ${THEME.heading}` : "none",
                outlineOffset: 2,
              }}
            />
          ))}
          <button
            type="button"
            onClick={() => applyCaptionColor(DEFAULT_CAPTION_COLOR)}
            style={{ ...buttonStyle, background: "transparent" }}
          >
            Reset to white
          </button>
        </div>

        <div
          aria-label="Caption color preview"
          style={{
            background: THEME.card,
            border: `1px solid ${THEME.border}`,
            borderRadius: 8,
            padding: "12px 16px",
          }}
        >
          <span style={{ color: previewColor, fontSize: 18, fontWeight: 600 }}>
            Aa — Sample caption
          </span>
        </div>
      </div>

      <div style={{ display: "grid", gap: 12 }}>
        <h3 style={subheadingStyle}>Logo</h3>
        <p style={{ color: THEME.muted, margin: 0, fontSize: 14, lineHeight: 1.5 }}>
          Shown at the top-right of the first image of every video. Stored only
          in this browser.
        </p>

        <div
          onDragOver={(event) => {
            event.preventDefault();
            setIsDraggingLogo(true);
          }}
          onDragLeave={() => setIsDraggingLogo(false)}
          onDrop={(event) => {
            event.preventDefault();
            setIsDraggingLogo(false);
            void handleLogoFile(event.dataTransfer.files?.[0] ?? null);
          }}
          style={{
            display: "grid",
            gap: 12,
            border: `1px dashed ${isDraggingLogo ? THEME.heading : THEME.border}`,
            borderRadius: 12,
            padding: 16,
          }}
        >
          <input
            ref={logoInputRef}
            id="branding-logo-file"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            aria-label="Logo image file"
            onChange={(event) => void handleLogoFile(event.target.files?.[0] ?? null)}
            style={{ display: "none" }}
          />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <button
              type="button"
              onClick={() => logoInputRef.current?.click()}
              aria-label="Browse for a logo image"
              style={buttonStyle}
            >
              Browse logo…
            </button>
            <span style={{ color: THEME.muted, fontSize: 14 }}>
              PNG, JPG, WebP or SVG, under 2MB — or drag and drop it here.
            </span>
          </div>

          {logoError ? (
            <p role="alert" style={{ color: THEME.error, fontSize: 14, margin: 0, lineHeight: 1.5 }}>
              {logoError}
            </p>
          ) : null}

          {logoDataUrl ? (
            <div style={{ display: "grid", gap: 8 }}>
              <div
                style={{
                  background: THEME.card,
                  border: `1px solid ${THEME.border}`,
                  borderRadius: 8,
                  padding: 12,
                  display: "inline-flex",
                }}
              >
                {/* data URL from the user's own file — rendered as <img>, never as markup */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={logoDataUrl}
                  alt="Your logo"
                  style={{ maxHeight: 80, maxWidth: "100%", objectFit: "contain" }}
                />
              </div>
              {logoName ? (
                <p style={helpStyle}>
                  {logoName}
                  {logoSize !== null ? ` · ${formatFileSize(logoSize)}` : ""}
                </p>
              ) : null}
              <div>
                <button type="button" onClick={handleRemoveLogo} style={buttonStyle}>
                  Remove logo
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {note ? (
        <p role="status" style={{ color: THEME.muted, fontSize: 14, margin: 0 }}>
          {note}
        </p>
      ) : null}
    </section>
  );
}
