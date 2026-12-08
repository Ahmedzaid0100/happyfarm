-- ================================================================
-- Crazy Farm: Final Verification & Idempotent Schema Repair Script
-- Run once in Supabase SQL Editor (https://supabase.com/dashboard)
-- Safe to run multiple times (100% idempotent).
-- ================================================================

-- 1. Ensure all required columns exist on public.players
ALTER TABLE public.players ADD COLUMN IF NOT EXISTS points BIGINT DEFAULT 0;
ALTER TABLE public.players ADD COLUMN IF NOT EXISTS wallet_address TEXT;
ALTER TABLE public.players ADD COLUMN IF NOT EXISTS hfc_balance NUMERIC DEFAULT 0;
ALTER TABLE public.players ADD COLUMN IF NOT EXISTS user_level INTEGER DEFAULT 1;
ALTER TABLE public.players ADD COLUMN IF NOT EXISTS farms_data JSONB DEFAULT '{}'::jsonb;
ALTER TABLE public.players ADD COLUMN IF NOT EXISTS invited_by BIGINT;
ALTER TABLE public.players ADD COLUMN IF NOT EXISTS referral_count INTEGER DEFAULT 0;
ALTER TABLE public.players ADD COLUMN IF NOT EXISTS nickname TEXT;
ALTER TABLE public.players ADD COLUMN IF NOT EXISTS last_seen TIMESTAMPTZ DEFAULT NOW();

-- 2. Ensure promo_codes table exists
CREATE TABLE IF NOT EXISTS public.promo_codes (
    code TEXT PRIMARY KEY,
    reward_cft NUMERIC NOT NULL DEFAULT 0,
    max_uses INTEGER,
    current_uses INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Ensure withdrawals table has expected columns
CREATE TABLE IF NOT EXISTS public.withdrawals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    telegram_id BIGINT NOT NULL,
    username TEXT,
    wallet_address TEXT NOT NULL,
    amount_hfc NUMERIC NOT NULL,
    fee_hfc NUMERIC DEFAULT 0,
    net_amount_hfc NUMERIC,
    status TEXT NOT NULL DEFAULT 'pending',
    tx_hash TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS fee_hfc NUMERIC DEFAULT 0;
ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS net_amount_hfc NUMERIC;
ALTER TABLE public.withdrawals ADD COLUMN IF NOT EXISTS tx_hash TEXT;

-- 4. Lock down direct PostgREST access (Edge Function uses service_role and bypasses RLS)
ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.players FROM anon, authenticated;
REVOKE ALL ON TABLE public.withdrawals FROM anon, authenticated;
REVOKE ALL ON TABLE public.promo_codes FROM anon, authenticated;

-- 5. Force PostgREST / Supabase schema cache reload immediately
NOTIFY pgrst, 'reload schema';

-- 6. Quick verification output
SELECT
    (SELECT COUNT(*) FROM public.players) AS total_players,
    (SELECT COUNT(*) FROM public.withdrawals) AS total_withdrawals,
    (SELECT COUNT(*) FROM public.promo_codes) AS total_promo_codes;
