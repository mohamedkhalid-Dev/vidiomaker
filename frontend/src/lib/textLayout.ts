/**
 * AI-decided caption placement ("textLayout").
 *
 * The content-writing model decides, per scene, exactly where that scene's
 * narration text sits on the image — not just what it says. The renderer
 * (lib/render.ts) and the live preview (SceneCaptionCanvas) both consume
 * this same shape, so preview is WYSIWYG with the final MP4.
 *
 * Coordinates are resolution/aspect independent fractions of the frame:
 * - `x`, `y` in [0, 1]: the anchor point (fraction of width / height).
 * - `align`: which horizontal edge of the text block sits at `x`
 *   ("left" = block extends right from x, "center" = centered on x,
 *   "right" = block extends left from x).
 * - `verticalAlign`: same idea vertically ("top" = block extends down
 *   from y, "middle" = centered on y, "bottom" = block extends up from y).
 * - `maxWidthRatio` in [0.2, 0.95]: widest the block may be (fraction of
 *   frame width). Text wraps inside it.
 * - `fontScale` in [0.6, 1.8]: multiplier on the aspect default font size
 *   (64px vertical / 48px horizontal).
 * - `maxLines` in [1, 6]: cap on wrapped lines (overflow gets "…").
 * - `backdrop`: draw the translucent dark box behind the text.
 *
 * `normalizeTextLayout` is the trust boundary: model output is untrusted,
 * so every field is clamped/validated and anything missing/invalid falls
 * back to DEFAULT_TEXT_LAYOUT (the old hardcoded bottom-center look).
 * Pure + isomorphic (browser and Route Handlers) — no imports.
 */

export type TextAlign = "left" | "center" | "right";
export type TextVerticalAlign = "top" | "middle" | "bottom";

export interface SceneTextLayout {
  x: number;
  y: number;
  align: TextAlign;
  verticalAlign: TextVerticalAlign;
  maxWidthRatio: number;
  fontScale: number;
  maxLines: number;
  backdrop: boolean;
}

/** The pre-feature look: centered block, bottom anchored near the frame bottom. */
export const DEFAULT_TEXT_LAYOUT: SceneTextLayout = {
  x: 0.5,
  y: 0.85,
  align: "center",
  verticalAlign: "bottom",
  maxWidthRatio: 0.88,
  fontScale: 1,
  maxLines: 5,
  backdrop: true,
};

export const TEXT_LAYOUT_LIMITS = {
  maxWidthRatio: { min: 0.2, max: 0.95 },
  fontScale: { min: 0.6, max: 1.8 },
  maxLines: { min: 1, max: 6 },
} as const;

const ALIGNS: readonly TextAlign[] = ["left", "center", "right"];
const VERTICAL_ALIGNS: readonly TextVerticalAlign[] = ["top", "middle", "bottom"];

function clampFraction(value: unknown, fallback: number): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

function clampRange(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function asAlign(value: unknown, fallback: TextAlign): TextAlign {
  return typeof value === "string" &&
    (ALIGNS as readonly string[]).includes(value)
    ? (value as TextAlign)
    : fallback;
}

function asVerticalAlign(
  value: unknown,
  fallback: TextVerticalAlign,
): TextVerticalAlign {
  const v = typeof value === "string" ? value : "";
  if (v === "center") return "middle"; // tolerate the natural synonym
  return (VERTICAL_ALIGNS as readonly string[]).includes(v)
    ? (v as TextVerticalAlign)
    : fallback;
}

/** 3x3 zone word ("top-left", "bottom-center", …) → anchor + alignment. */
const ZONE_MAP: Record<
  string,
  { x: number; y: number; align: TextAlign; verticalAlign: TextVerticalAlign }
> = {
  "top-left": { x: 0.04, y: 0.04, align: "left", verticalAlign: "top" },
  "top-center": { x: 0.5, y: 0.04, align: "center", verticalAlign: "top" },
  "top-right": { x: 0.96, y: 0.04, align: "right", verticalAlign: "top" },
  "middle-left": { x: 0.04, y: 0.5, align: "left", verticalAlign: "middle" },
  "middle-center": { x: 0.5, y: 0.5, align: "center", verticalAlign: "middle" },
  center: { x: 0.5, y: 0.5, align: "center", verticalAlign: "middle" },
  "middle-right": { x: 0.96, y: 0.5, align: "right", verticalAlign: "middle" },
  "bottom-left": { x: 0.04, y: 0.96, align: "left", verticalAlign: "bottom" },
  "bottom-center": { x: 0.5, y: 0.85, align: "center", verticalAlign: "bottom" },
  "bottom-right": { x: 0.96, y: 0.96, align: "right", verticalAlign: "bottom" },
};

export const TEXT_LAYOUT_ZONE_NAMES = Object.keys(ZONE_MAP);

/** Layout for a 3x3 zone word, keeping the base layout's size/backdrop settings. */
export function layoutForZone(
  zone: string,
  base?: SceneTextLayout | null,
): SceneTextLayout {
  const z = ZONE_MAP[zone.trim().toLowerCase().replace(/\s+/g, "-")];
  const keep = base ?? DEFAULT_TEXT_LAYOUT;
  if (!z) return normalizeTextLayout(keep);
  return {
    ...normalizeTextLayout(keep),
    x: z.x,
    y: z.y,
    align: z.align,
    verticalAlign: z.verticalAlign,
  };
}

/** Zone word matching a layout's anchor/alignment, or "" when between zones. */
export function zoneForLayout(layout: SceneTextLayout): string {
  for (const [name, z] of Object.entries(ZONE_MAP)) {
    if (
      Math.abs(z.x - layout.x) < 0.02 &&
      Math.abs(z.y - layout.y) < 0.02 &&
      z.align === layout.align &&
      z.verticalAlign === layout.verticalAlign
    ) {
      return name;
    }
  }
  return "";
}

/**
 * Coerce ANY model/user/DB value into a safe SceneTextLayout.
 * Accepts camelCase and snake_case keys, a `zone`/`position` word when
 * coordinates are absent, and partial objects (missing fields fall back
 * per-field — a model returning only `{x, y}` still gets its placement).
 */
export function normalizeTextLayout(value: unknown): SceneTextLayout {
  if (value === null || typeof value !== "object") {
    return { ...DEFAULT_TEXT_LAYOUT };
  }
  const row = value as Record<string, unknown>;
  const zoneRaw = row.zone ?? row.position;
  const zone =
    typeof zoneRaw === "string"
      ? ZONE_MAP[zoneRaw.trim().toLowerCase().replace(/\s+/g, "-")]
      : undefined;

  const fallback = zone ?? DEFAULT_TEXT_LAYOUT;
  const alignIn = row.align ?? row.alignment ?? row.horizontalAlign;
  const verticalIn =
    row.verticalAlign ?? row.vertical_align ?? row.valign ?? row.verticalAlignment;

  const backdropRaw = row.backdrop ?? row.showBackdrop ?? row.show_backdrop;
  const backdrop =
    typeof backdropRaw === "boolean"
      ? backdropRaw
      : typeof backdropRaw === "string"
        ? backdropRaw.trim().toLowerCase() !== "false"
        : DEFAULT_TEXT_LAYOUT.backdrop;

  const maxLinesRaw = row.maxLines ?? row.max_lines;
  const maxLinesNum =
    typeof maxLinesRaw === "number"
      ? maxLinesRaw
      : typeof maxLinesRaw === "string"
        ? Number(maxLinesRaw)
        : NaN;

  return {
    x: clampFraction(row.x, fallback.x),
    y: clampFraction(row.y, fallback.y),
    align: asAlign(alignIn, fallback.align),
    verticalAlign: asVerticalAlign(verticalIn, fallback.verticalAlign),
    maxWidthRatio: clampRange(
      row.maxWidthRatio ?? row.max_width_ratio ?? row.maxWidth ?? row.max_width,
      TEXT_LAYOUT_LIMITS.maxWidthRatio.min,
      TEXT_LAYOUT_LIMITS.maxWidthRatio.max,
      DEFAULT_TEXT_LAYOUT.maxWidthRatio,
    ),
    fontScale: clampRange(
      row.fontScale ?? row.font_scale ?? row.scale,
      TEXT_LAYOUT_LIMITS.fontScale.min,
      TEXT_LAYOUT_LIMITS.fontScale.max,
      DEFAULT_TEXT_LAYOUT.fontScale,
    ),
    maxLines: Number.isFinite(maxLinesNum)
      ? Math.min(
          TEXT_LAYOUT_LIMITS.maxLines.max,
          Math.max(TEXT_LAYOUT_LIMITS.maxLines.min, Math.round(maxLinesNum)),
        )
      : DEFAULT_TEXT_LAYOUT.maxLines,
    backdrop,
  };
}

/** True when the value carries an actual placement (not just defaults). */
export function hasTextLayout(value: unknown): boolean {
  return value !== null && typeof value === "object";
}

/** Short human label for badges/debug, e.g. "bottom-center · x 50% y 85%". */
export function describeTextLayout(layout: SceneTextLayout): string {
  const vertical =
    layout.verticalAlign === "middle"
      ? "middle"
      : layout.verticalAlign;
  const horizontal =
    layout.align === "center"
      ? "center"
      : layout.align === "left"
        ? "left"
        : "right";
  return `${vertical}-${horizontal} · x ${Math.round(layout.x * 100)}% y ${Math.round(layout.y * 100)}%`;
}

/**
 * Prompt fragment shared by generate-script + regenerate-scene so both
 * routes ask the model for placement in exactly the same terms.
 * Kept here (single source) — Route Handlers import it.
 */
export const TEXT_LAYOUT_PROMPT_SPEC =
  'You also decide exactly where each scene\'s narration text is placed on the image. ' +
  'Every scene MUST include "textLayout": { "x": 0.5, "y": 0.85, "align": "center", ' +
  '"verticalAlign": "bottom", "maxWidthRatio": 0.88, "fontScale": 1.0, "maxLines": 5, "backdrop": true }. ' +
  "x and y are fractions of the frame (0 = left/top edge, 1 = right/bottom edge) for the text block's anchor point. " +
  '"align" is which horizontal edge of the block sits at x ("left" | "center" | "right"); ' +
  '"verticalAlign" is which vertical edge sits at y ("top" | "middle" | "bottom"). ' +
  '"maxWidthRatio" is the widest the block may be, as a fraction of frame width (0.2-0.95). ' +
  '"fontScale" scales the caption font (0.6-1.8; 1.0 is standard, larger for short emphatic lines). ' +
  '"backdrop" true draws a dark box behind the text for readability. ' +
  "Place the text where it reads best against YOUR imagePrompt composition: pick coordinates that land on calm, " +
  "uncluttered negative space (empty sky, wall, ground shadow, dark foreground) and keep the main subject clear of it. " +
  "Vary placement across scenes when the composition calls for it (e.g. top over sky, middle over a calm wall, " +
  "bottom over foreground) instead of always bottom-center. " +
  "Then make each imagePrompt reserve that region: explicitly ask for empty uncluttered space at the text location " +
  "(e.g. 'clear empty sky in the upper third for caption text, subject low in frame') and keep faces/important detail " +
  "away from the text block. Keep every block fully inside the frame with margin from all edges.";
