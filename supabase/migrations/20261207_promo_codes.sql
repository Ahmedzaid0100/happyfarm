-- ============================================================================
-- Crazy Farm - Promo Codes Table Migration
-- Run this in Supabase Dashboard -> SQL Editor
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.promo_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  reward_points BIGINT DEFAULT 0,
  reward_cft BIGINT DEFAULT 0,
  max_uses INTEGER,
  current_uses INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;

-- Drop any existing policies
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'promo_codes'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.promo_codes', pol.policyname);
  END LOOP;
END $$;

-- Lockdown: anon must not read or touch promo rows directly.
-- Promo redemption goes through the Edge Function (service_role, which bypasses RLS).
REVOKE ALL ON TABLE public.promo_codes FROM anon, authenticated;

-- Insert the CRAZY2026 promo code (100,000 pts + 500 CFT, max 100 uses)
INSERT INTO public.promo_codes (code, reward_points, reward_cft, max_uses, is_active)
VALUES ('CRAZY2026', 100000, 500, 100, true)
ON CONFLICT (code) DO NOTHING;

-- Create index for faster lookups
CREATE INDEX IF NOT EXISTS idx_promo_codes_code_active ON public.promo_codes (code) WHERE is_active = true;