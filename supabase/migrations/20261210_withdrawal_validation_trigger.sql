-- ============================================================================
-- Withdrawal validation trigger (SERVER-SIDE BACKSTOP)
--
-- This reproduces the validation-only trigger that is currently deployed on
-- the production database. It VALIDATES withdrawal rows but does NOT deduct
-- the balance — the deduction happens atomically in the crazy-farm-api Edge
-- Function (submit_withdrawal), so there is no double-deduction.
--
-- Running this file is idempotent (CREATE OR REPLACE + DROP IF EXISTS), so it
-- is safe to apply to a database that already has this trigger.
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
BEGIN
  IF NEW.telegram_id IS NULL OR NEW.telegram_id !~ '^[0-9]{5,15}$' THEN
    RAISE EXCEPTION 'Security Reject: Invalid Telegram ID';
  END IF;

  IF COALESCE(NEW.status, '') <> 'pending' THEN
    RAISE EXCEPTION 'Security Reject: Initial withdrawal status must be pending';
  END IF;

  IF NEW.amount IS NULL OR NEW.amount < 2000 OR NEW.amount > 5000 THEN
    RAISE EXCEPTION 'Security Reject: Withdrawal amount must be between 2000 and 5000 CFT';
  END IF;

  IF COALESCE(NEW.fee, -1) <> 70 OR COALESCE(NEW.net_amount, -1) <> (NEW.amount - 70) THEN
    RAISE EXCEPTION 'Security Reject: Invalid network fee or net amount';
  END IF;

  SELECT * INTO v_player FROM public.players
  WHERE telegram_id = NEW.telegram_id::bigint FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Security Reject: Player account does not exist';
  END IF;

  IF COALESCE(v_player.user_level, 1) < 5 THEN
    RAISE EXCEPTION 'Security Reject: Main Farm Level 5+ required';
  END IF;

  v_cft := COALESCE(NULLIF(v_player.farms_data->>'cft_balance', '')::numeric, v_player.hfc_balance::numeric, 0);
  IF v_cft < NEW.amount THEN
    RAISE EXCEPTION 'Security Reject: Insufficient CFT balance';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_withdrawal_before_insert ON public.withdrawals;
CREATE TRIGGER trg_validate_withdrawal_before_insert
  BEFORE INSERT ON public.withdrawals
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_withdrawal_before_insert();
