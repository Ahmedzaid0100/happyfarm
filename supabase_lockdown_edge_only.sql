-- ============================================================================
-- Crazy Farm - 100% Zero-Trust Database Lockdown (Edge Function Only)
-- IMPORTANT: Run this ONLY AFTER deploying Edge Function `crazy-farm-api`
-- and updating index.html & bot.py!
-- ============================================================================

ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawals ENABLE ROW LEVEL SECURITY;

-- Drop ALL public/anon/authenticated policies on players, withdrawals, promo_codes
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN ('players', 'withdrawals', 'promo_codes')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- Revoke ALL direct table privileges from anon & authenticated roles
-- (Only Supabase service_role inside the Edge Function can read/write)
REVOKE ALL ON TABLE public.players FROM anon, authenticated;
REVOKE ALL ON TABLE public.withdrawals FROM anon, authenticated;

DO $$
BEGIN
  IF to_regclass('public.promo_codes') IS NOT NULL THEN
    ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.promo_codes FROM anon, authenticated;
  END IF;
END $$;
