-- ============================================================================
-- Crazy Farm - Supabase Security Hardening & Scam Cleanup Script
-- Run this once in Supabase Dashboard -> SQL Editor
-- ============================================================================

-- 1. CLEANUP: Remove all 7 confirmed scam/API-injected withdrawal requests
DELETE FROM public.withdrawals
WHERE id IN (3, 4, 5, 6, 11, 12, 9915881001)
   OR telegram_id IN ('999777444', '999777111', 'cl24novA1', '750219587', '999000777', '9915881001')
   OR telegram_id !~ '^[0-9]{5,15}$';

-- Ensure any leftover scam/probe player accounts are also removed
DELETE FROM public.players
WHERE telegram_id IN (999777111, 999000777, 999000999, 750219587, 777000190452);

-- ============================================================================
-- 2. ROW LEVEL SECURITY (RLS): Block DELETE & unauthorized status tampering
-- ============================================================================

ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawals ENABLE ROW LEVEL SECURITY;

-- Drop old permissive policies dynamically on players & withdrawals
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN ('players', 'withdrawals')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- ============================================================================
-- RLS is now a FULL LOCKDOWN. Every legitimate read/write goes through the
-- `crazy-farm-api` Edge Function, which uses the service_role key (bypasses
-- RLS and holds full table grants). The browser's public anon key therefore
-- must have ZERO direct access to these tables:
--   * drop ALL anon/authenticated policies (done by the DO block above), and
--   * REVOKE every table privilege from anon & authenticated.
-- With no policies + revoked privileges, an anonymous client touching
-- players/withdrawals/postgrest gets no rows and no write — closing the
-- cross-player PII read and the 4999-per-request CFT inflation vector that
-- the old `USING (true)` policies allowed.
-- ============================================================================
REVOKE ALL ON TABLE public.players FROM anon, authenticated;
REVOKE ALL ON TABLE public.withdrawals FROM anon, authenticated;

-- Protect promo_codes if table exists (read-only + safe increment, no delete/insert by anon)
DO $$
DECLARE
  pol record;
BEGIN
  IF to_regclass('public.promo_codes') IS NOT NULL THEN
    ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;
    FOR pol IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'promo_codes'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.promo_codes', pol.policyname);
    END LOOP;
    -- Lockdown: anon must not read or touch promo rows directly. Promo redemption
    -- goes through the Edge Function (service_role, which bypasses RLS).
    REVOKE ALL ON TABLE public.promo_codes FROM anon, authenticated;
  END IF;
END $$;

-- ============================================================================
-- 3. SERVER-SIDE ANTI-CHEAT TRIGGER ON PLAYERS (Blocks Direct REST API Injection)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.protect_players_anti_cheat()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old_cft numeric := 0;
  v_new_cft numeric := 0;
  v_wallet text := COALESCE(trim(NEW.wallet_address), '');
BEGIN
  -- 1. Reject invalid/synthetic small IDs
  IF NEW.telegram_id IS NULL OR NEW.telegram_id < 10000 THEN
    RAISE EXCEPTION 'Anti-Cheat: Invalid telegram_id';
  END IF;

  -- 2. Anti-Sybil: Prevent linking a TON wallet already owned by another player
  IF v_wallet <> '' THEN
    IF length(v_wallet) < 48 OR (v_wallet NOT LIKE 'EQ%' AND v_wallet NOT LIKE 'UQ%' AND v_wallet NOT LIKE '0:%') THEN
      RAISE EXCEPTION 'Anti-Cheat: Invalid TON wallet format';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.players
      WHERE wallet_address = v_wallet AND telegram_id <> NEW.telegram_id
    ) THEN
      RAISE EXCEPTION 'Anti-Sybil: This TON wallet is already linked to another account';
    END IF;
  END IF;

  v_new_cft := COALESCE(NULLIF(NEW.farms_data->>'cft_balance', '')::numeric, NEW.hfc_balance::numeric, 0);

  IF TG_OP = 'INSERT' THEN
    -- Block creating a new account with pre-injected high stats
    IF COALESCE(NEW.points, 0) > 25000 THEN
      RAISE EXCEPTION 'Anti-Cheat: Initial points ceiling exceeded';
    END IF;
    IF v_new_cft > 50 OR COALESCE(NEW.hfc_balance, 0) > 50 THEN
      RAISE EXCEPTION 'Anti-Cheat: Initial CFT ceiling exceeded';
    END IF;
    IF COALESCE(NEW.user_level, 1) > 2 THEN
      RAISE EXCEPTION 'Anti-Cheat: Initial level ceiling exceeded';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_old_cft := COALESCE(NULLIF(OLD.farms_data->>'cft_balance', '')::numeric, OLD.hfc_balance::numeric, 0);

    -- Velocity checks (blocks 0 -> 250,000 spikes in a single API call)
    IF COALESCE(NEW.points, 0) - COALESCE(OLD.points, 0) > 500000 THEN
      RAISE EXCEPTION 'Anti-Cheat: Points spike blocked';
    END IF;
    IF (v_new_cft - v_old_cft) > 5000 OR (COALESCE(NEW.hfc_balance, 0) - COALESCE(OLD.hfc_balance, 0)) > 5000 THEN
      RAISE EXCEPTION 'Anti-Cheat: CFT spike blocked';
    END IF;
    IF COALESCE(NEW.user_level, 1) - COALESCE(OLD.user_level, 1) > 5 THEN
      RAISE EXCEPTION 'Anti-Cheat: Level jump blocked';
    END IF;

    -- Block setting high CFT or high level with empty farms_data (signature of raw REST injection)
    IF (v_new_cft > 50 OR COALESCE(NEW.user_level, 1) >= 5)
       AND (NEW.farms_data IS NULL OR NEW.farms_data = '{}'::jsonb) THEN
      RAISE EXCEPTION 'Anti-Cheat: Progressed account requires valid gameplay farms_data';
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_players_anti_cheat ON public.players;
CREATE TRIGGER trg_protect_players_anti_cheat
  BEFORE INSERT OR UPDATE ON public.players
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_players_anti_cheat();

-- ============================================================================
-- 4. SERVER-SIDE WITHDRAWAL VALIDATOR TRIGGER (Blocks All Fake Withdrawals)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.validate_withdrawal_before_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player public.players%ROWTYPE;
  v_cft numeric := 0;
  v_new_cft numeric := 0;
  v_farms jsonb;
BEGIN
  -- 1. Enforce real numeric Telegram ID (blocks cl24novA1, guest_dev, etc.)
  IF NEW.telegram_id IS NULL OR NEW.telegram_id !~ '^[0-9]{5,15}$' THEN
    RAISE EXCEPTION 'Security Reject: Invalid Telegram ID';
  END IF;

  -- 2. Force initial status = 'pending'
  IF COALESCE(NEW.status, '') <> 'pending' THEN
    RAISE EXCEPTION 'Security Reject: Initial withdrawal status must be pending';
  END IF;

  -- 3. Enforce strict withdrawal limits & exact fee (2000 - 5000 CFT, Fee = 70)
  IF NEW.amount IS NULL OR NEW.amount < 2000 OR NEW.amount > 5000 THEN
    RAISE EXCEPTION 'Security Reject: Withdrawal amount must be between 2000 and 5000 CFT';
  END IF;

  IF COALESCE(NEW.fee, -1) <> 70 OR COALESCE(NEW.net_amount, -1) <> (NEW.amount - 70) THEN
    RAISE EXCEPTION 'Security Reject: Invalid network fee or net amount';
  END IF;

  -- 4. Enforce valid TON wallet format
  IF NEW.wallet_address IS NULL OR length(trim(NEW.wallet_address)) < 48
     OR (NEW.wallet_address NOT LIKE 'EQ%' AND NEW.wallet_address NOT LIKE 'UQ%' AND NEW.wallet_address NOT LIKE '0:%') THEN
    RAISE EXCEPTION 'Security Reject: Invalid TON wallet address';
  END IF;

  -- 5. Lock & verify player record in players table
  SELECT * INTO v_player
  FROM public.players
  WHERE telegram_id = NEW.telegram_id::bigint
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Security Reject: Player account does not exist';
  END IF;

  -- 6. Minimum Farm Level 5 required
  IF COALESCE(v_player.user_level, 1) < 5 THEN
    RAISE EXCEPTION 'Security Reject: Main Farm Level 5+ required (current: %)', COALESCE(v_player.user_level, 1);
  END IF;

  -- 7. Require genuine gameplay metadata
  IF v_player.farms_data IS NULL OR v_player.farms_data = '{}'::jsonb THEN
    RAISE EXCEPTION 'Security Reject: No verified gameplay history';
  END IF;

  -- 8. Verify wallet matches player's bound wallet
  IF COALESCE(trim(v_player.wallet_address), '') = '' OR v_player.wallet_address <> NEW.wallet_address THEN
    RAISE EXCEPTION 'Security Reject: Destination wallet does not match linked account wallet';
  END IF;

  -- 9. Anti-Sybil: Block one wallet receiving withdrawals from multiple accounts
  IF EXISTS (
    SELECT 1 FROM public.withdrawals
    WHERE wallet_address = NEW.wallet_address
      AND telegram_id <> NEW.telegram_id
      AND COALESCE(status, 'pending') <> 'rejected'
  ) THEN
    RAISE EXCEPTION 'Security Reject: Wallet already associated with another withdrawal account';
  END IF;

  -- 10. Enforce 3-day (72h) server-side withdrawal cooldown
  IF EXISTS (
    SELECT 1 FROM public.withdrawals
    WHERE telegram_id = NEW.telegram_id
      AND COALESCE(status, 'pending') <> 'rejected'
      AND created_at > (now() - interval '3 days')
  ) THEN
    RAISE EXCEPTION 'Security Reject: 3-day withdrawal cooldown is active';
  END IF;

  -- 11. Verify actual CFT balance & atomically deduct it
  v_cft := COALESCE(NULLIF(v_player.farms_data->>'cft_balance', '')::numeric, v_player.hfc_balance::numeric, 0);
  IF v_cft < NEW.amount THEN
    RAISE EXCEPTION 'Security Reject: Insufficient CFT balance (available: %, requested: %)', v_cft, NEW.amount;
  END IF;

  v_new_cft := GREATEST(0, v_cft - NEW.amount);
  v_farms := jsonb_set(COALESCE(v_player.farms_data, '{}'::jsonb), '{cft_balance}', to_jsonb(v_new_cft), true);

  UPDATE public.players
  SET hfc_balance = floor(v_new_cft)::bigint,
      farms_data = v_farms,
      last_active = now()
  WHERE telegram_id = v_player.telegram_id;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_withdrawal_before_insert ON public.withdrawals;
CREATE TRIGGER trg_validate_withdrawal_before_insert
  BEFORE INSERT ON public.withdrawals
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_withdrawal_before_insert();
