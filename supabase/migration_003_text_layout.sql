-- Vidiomaker — AI-decided caption placement per scene.
-- The content-writing model returns a textLayout per scene (see
-- frontend/src/lib/textLayout.ts): anchor x/y as frame fractions, align /
-- verticalAlign, maxWidthRatio, fontScale, maxLines, backdrop.
-- Stored as jsonb on scenes; NULL = legacy bottom-center default, so this
-- is fully backward-compatible with rows written before this migration.
-- Idempotent: safe to re-run. Already applied to the hosted project via
-- MCP (migration "add_scene_text_layout", 2027-01-01).

alter table public.scenes
  add column if not exists text_layout jsonb;
