-- ============================================================================
-- Crazy Farm - ROLLBACK for supabase_security_hardening.sql
-- Restores the previous "open" RLS behavior so the anon key can read &
-- write all rows again (old policies: SELECT USING (true), UPDATE USING
-- (true) with telegram_id >= 10000, withdrawals insert with pending).
--
-- Run this ONLY if the lockdown broke the game, e.g. because the
-- crazy-farm-api Edge Function is not deployed / not working.
-- Run in Supabase Dashboard -> SQL Editor.
-- ============================================================================

GRANT ALL ON TABLE public.players TO anon, authenticated;
GRANT ALL ON TABLE public.withdrawals TO anon, authenticated;

DO $$
BEGIN
  IF to_regclass('public.promo_codes') IS NOT NULL THEN
    GRANT ALL ON TABLE public.promo_codes TO anon, authenticated;
  END IF;
END $$;

ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawals ENABLE ROW LEVEL SECURITY;

-- Restore the previous permissive policies (same as before the lockdown)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'players' AND policyname = 'players_select_anon'
  ) THEN
    CREATE POLICY "players_select_anon" ON public.players
      FOR SELECT TO anon, authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'players' AND policyname = 'players_insert_anon'
  ) THEN
    CREATE POLICY "players_insert_anon" ON public.players
      FOR INSERT TO anon, authenticated WITH CHECK (telegram_id >= 10000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'players' AND policyname = 'players_update_anon'
  ) THEN
    CREATE POLICY "players_update_anon" ON public.players
      FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (telegram_id >= 10000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'withdrawals' AND policyname = 'withdrawals_select_anon'
  ) THEN
    CREATE POLICY "withdrawals_select_anon" ON public.withdrawals
      FOR SELECT TO anon, authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'withdrawals' AND policyname = 'withdrawals_insert_anon'
  ) THEN
    CREATE POLICY "withdrawals_insert_anon" ON public.withdrawals
      FOR INSERT TO anon, authenticated WITH CHECK (status = 'pending');
  END IF;
END $$;

DO $$
DECLARE
  pol record;
BEGIN
  IF to_regclass('public.promo_codes') IS NOT NULL THEN
    ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'promo_codes'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.promo_codes', pol.policyname);
    END LOOP;
    CREATE POLICY "promo_select_anon" ON public.promo_codes
      FOR SELECT TO anon, authenticated USING (is_active = true);
    CREATE POLICY "promo_update_uses_anon" ON public.promo_codes
      FOR UPDATE TO anon, authenticated USING (is_active = true) WITH CHECK (is_active = true);
  END IF;
END $$;

-- NOTE: the anti-cheat & withdrawal-validation triggers are intentionally
-- left in place. Row-level triggers fire for every role, including
-- service_role (the Edge Function), which is by design: the Edge Function's
-- own caps (max deltas, pending-only inserts, etc.) already match the
-- trigger limits, so legitimate app traffic passes while raw injection
-- stays blocked. To fully remove the triggers, run:
--   DROP TRIGGER IF EXISTS trg_protect_players_anti_cheat ON public.players;
--   DROP TRIGGER IF EXISTS trg_validate_withdrawal_before_insert ON public.withdrawals;
