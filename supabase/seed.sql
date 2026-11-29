-- =============================================================================
-- RHYVIA Canonical Seed Data
-- =============================================================================
-- Seeds ONLY the 14 canonical rhythm games and 5 global forum categories.
-- Venues start completely empty on launch (community-contributed & moderated).
-- Safe to run multiple times (idempotent upsert by slug).
-- =============================================================================

INSERT INTO public.games (slug, name, short_name, publisher, accent_color, is_active, sort_order)
VALUES
  ('maimai-dx', 'maimai DX', 'maimai', 'SEGA', '#0EA5E9', true, 1),
  ('chunithm', 'CHUNITHM', 'CHUNI', 'SEGA', '#F59E0B', true, 2),
  ('ongeki', 'O.N.G.E.K.I.', 'ONGEKI', 'SEGA', '#EC4899', true, 3),
  ('sound-voltex', 'SOUND VOLTEX', 'SDVX', 'KONAMI', '#06B6D4', true, 4),
  ('ddr', 'DanceDanceRevolution', 'DDR', 'KONAMI', '#10B981', true, 5),
  ('beatmania-iidx', 'beatmania IIDX', 'IIDX', 'KONAMI', '#EF4444', true, 6),
  ('taiko-no-tatsujin', 'Taiko no Tatsujin', 'Taiko', 'Bandai Namco', '#F97316', true, 7),
  ('pump-it-up', 'Pump It Up', 'PIU', 'Andamiro', '#E11D48', true, 8),
  ('wacca', 'WACCA', 'WACCA', 'Marvelous', '#D946EF', true, 9),
  ('jubeat', 'jubeat', 'jubeat', 'KONAMI', '#84CC16', true, 10),
  ('popn-music', 'pop''n music', 'pop''n', 'KONAMI', '#F43F5E', true, 11),
  ('gitadora', 'GITADORA', 'GITADORA', 'KONAMI', '#FB923C', true, 12),
  ('groove-coaster', 'GROOVE COASTER', 'GC', 'TAITO', '#38BDF8', true, 13),
  ('dancerush-stardom', 'DANCERUSH STARDOM', 'DRS', 'KONAMI', '#14B8A6', true, 14)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  short_name = EXCLUDED.short_name,
  publisher = EXCLUDED.publisher,
  accent_color = EXCLUDED.accent_color,
  is_active = EXCLUDED.is_active,
  sort_order = EXCLUDED.sort_order;

INSERT INTO public.forum_categories (slug, name, description, sort_order)
VALUES
  ('general', 'General Discussion', 'Rhythm-game news, personal milestones, and community conversation across all titles.', 1),
  ('arcade-hunting', 'Arcade Hunting & Travel', 'Finding cabinets while traveling, regional scene tips, and arcade recommendations.', 2),
  ('hardware-tech', 'Hardware & Maintenance', 'Buttons, touch rings, sensors, e-amusement/Aime card notes, and cabinet care.', 3),
  ('events-meetups', 'Events & Meetups', 'Local tournaments, casual arcade sessions, and international community meetups.', 4),
  ('site-feedback', 'Site Feedback', 'Bug reports, map data suggestions, and feature ideas for RHYVIA.', 5)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  sort_order = EXCLUDED.sort_order;
