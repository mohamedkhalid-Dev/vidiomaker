/**
 * Branding — caption font color + first-image logo, localStorage persistence.
 * Keys are browser-only (never committed, never sent to a server as settings);
 * renderers read these values client-side when burning captions/logo into
 * video frames (see lib/render.ts). Events let previews refresh live.
 */

export const CAPTION_COLOR_KEY = "vidiomaker.caption_color";
export const LOGO_DATA_URL_KEY = "vidiomaker.logo_data_url";
export const BRANDING_CHANGED_EVENT = "vidiomaker:branding";
export const DEFAULT_CAPTION_COLOR = "#FFFFFF";
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;

export interface BrandingSettings {
  captionColor: string;
  logoDataUrl: string | null;
}

const ALLOWED_LOGO_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);
const ALLOWED_LOGO_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".svg"];
// A 2MB file becomes ~2.8M base64 chars; cap stored data URLs well above that
// so a corrupt/tampered value cannot bloat localStorage or the render loop.
const MAX_LOGO_DATA_URL_CHARS = 4_000_000;
const HEX_COLOR_PATTERN = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const LOGO_DATA_URL_PATTERN = /^data:image\/[a-z0-9.+-]+;base64,/i;

function readKey(key: string, fallback = ""): string {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return typeof raw === "string" ? raw : fallback;
  } catch {
    return fallback;
  }
}

function writeKey(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode) — caller keeps in-memory state.
  }
}

function removeKey(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

function notifyBrandingChanged(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event(BRANDING_CHANGED_EVENT));
  } catch {
    // Non-fatal: previews also re-read on mount/storage events.
  }
}

/** True when the value parses as "#RGB" / "#RRGGBB" (leading "#" optional). */
export function isValidCaptionColor(value: unknown): boolean {
  return typeof value === "string" && HEX_COLOR_PATTERN.test(value.trim());
}

/**
 * Normalize a caption color to uppercase "#RRGGBB".
 * Accepts "#RGB"/"#RRGGBB" with or without the leading "#"; anything else
 * falls back to DEFAULT_CAPTION_COLOR.
 */
export function normalizeCaptionColor(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_CAPTION_COLOR;
  const trimmed = value.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `#${trimmed.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    const expanded = trimmed
      .split("")
      .map((char) => char + char)
      .join("");
    return `#${expanded.toUpperCase()}`;
  }
  return DEFAULT_CAPTION_COLOR;
}

/**
 * Load saved branding (SSR-safe: defaults on the server). The logo is only
 * returned when it looks like a base64 image data URL of sane length, so a
 * tampered storage value can never inject markup into <img>/canvas.
 */
export function loadBrandingSettings(): BrandingSettings {
  const storedLogo = readKey(LOGO_DATA_URL_KEY);
  const logoDataUrl =
    storedLogo.length > 0 &&
    storedLogo.length <= MAX_LOGO_DATA_URL_CHARS &&
    LOGO_DATA_URL_PATTERN.test(storedLogo)
      ? storedLogo
      : null;
  return {
    captionColor: normalizeCaptionColor(
      readKey(CAPTION_COLOR_KEY, DEFAULT_CAPTION_COLOR),
    ),
    logoDataUrl,
  };
}

/** Normalize, persist, and broadcast a caption color. Returns the stored value. */
export function saveCaptionColor(color: string): string {
  const normalized = normalizeCaptionColor(color);
  writeKey(CAPTION_COLOR_KEY, normalized);
  notifyBrandingChanged();
  return normalized;
}

/**
 * Persist (or, with null/empty, remove) the logo data URL.
 * Throws a friendly Error for a non-image data URL or an oversized value so
 * the UI can show it instead of failing silently.
 */
export function saveLogoDataUrl(dataUrl: string | null): void {
  if (dataUrl === null || dataUrl.trim().length === 0) {
    removeKey(LOGO_DATA_URL_KEY);
    notifyBrandingChanged();
    return;
  }
  if (!dataUrl.startsWith("data:image/")) {
    throw new Error("Logo must be a PNG, JPG, WebP or SVG image.");
  }
  if (dataUrl.length > MAX_LOGO_DATA_URL_CHARS) {
    throw new Error("Logo is too large — please use an image under 2MB.");
  }
  writeKey(LOGO_DATA_URL_KEY, dataUrl);
  notifyBrandingChanged();
}

/** Remove both branding keys (caption color falls back to the default). */
export function clearBrandingSettings(): void {
  removeKey(CAPTION_COLOR_KEY);
  removeKey(LOGO_DATA_URL_KEY);
  notifyBrandingChanged();
}

/**
 * Validate an uploaded logo file and read it as a data URL.
 * Type is checked by MIME, falling back to the file extension (some browsers
 * report an empty/octet-stream type for SVG); size must be 1B..2MB.
 */
export async function fileToLogoDataUrl(file: File): Promise<string> {
  const mime = (file.type || "").toLowerCase();
  const extensionOk = ALLOWED_LOGO_EXTENSIONS.some((ext) =>
    file.name.toLowerCase().endsWith(ext),
  );
  if (!ALLOWED_LOGO_TYPES.has(mime) && !extensionOk) {
    throw new Error("Logo must be a PNG, JPG, WebP or SVG image.");
  }
  if (file.size <= 0) {
    throw new Error("Logo file is empty — please choose an image.");
  }
  if (file.size > MAX_LOGO_BYTES) {
    throw new Error("Logo is too large — please use an image under 2MB.");
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string" && reader.result.length > 0) {
        resolve(reader.result);
      } else {
        reject(new Error("Could not read that logo image. Please try again."));
      }
    };
    reader.onerror = () =>
      reject(new Error("Could not read that logo image. Please try again."));
    reader.readAsDataURL(file);
  });
}
