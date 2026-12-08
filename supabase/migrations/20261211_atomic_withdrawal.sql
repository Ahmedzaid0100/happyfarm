-- ============================================================================
-- Atomic withdrawal: validates and reserves the CFT balance in one transaction.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.submit_withdrawal_atomic(
  p_telegram_id bigint,
  p_username text,
  p_full_name text,
  p_wallet_address text,
  p_amount bigint,
  p_fee bigint,
  p_net_amount bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_player record;
  v_farms jsonb;
  v_current_cft numeric;
  v_new_cft numeric;
  v_now timestamptz := now();
  v_withdrawal record;
BEGIN
  IF p_telegram_id IS NULL OR p_telegram_id < 10000 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_player');
  END IF;

  IF p_amount < 2000 OR p_amount > 5000 OR p_fee <> 70 OR p_net_amount <> (p_amount - p_fee) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_amount');
  END IF;

  SELECT * INTO v_player
  FROM public.players
  WHERE telegram_id = p_telegram_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'player_not_found');
  END IF;

  IF COALESCE(v_player.user_level, 1) < 5 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'level_required');
  END IF;

  v_farms := COALESCE(v_player.farms_data, '{}'::jsonb);
  v_current_cft := COALESCE(NULLIF(v_farms->>'cft_balance', '')::numeric, v_player.hfc_balance::numeric, 0);
  IF v_current_cft < p_amount THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'insufficient_balance');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.withdrawals
    WHERE telegram_id = p_telegram_id::text
      AND COALESCE(status, 'pending') <> 'rejected'
      AND created_at > (v_now - interval '3 days')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cooldown');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.withdrawals
    WHERE wallet_address = p_wallet_address
      AND telegram_id <> p_telegram_id::text
      AND COALESCE(status, 'pending') <> 'rejected'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'wallet_in_use');
  END IF;

  -- Bind wallet_address first (only if not yet bound) so BEFORE INSERT trigger validates cleanly,
  -- while checking mismatch if another wallet was already bound to this account.
  IF COALESCE(trim(v_player.wallet_address), '') <> '' AND trim(v_player.wallet_address) <> trim(p_wallet_address) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'wallet_mismatch');
  END IF;

  IF COALESCE(trim(v_player.wallet_address), '') = '' THEN
    UPDATE public.players
    SET wallet_address = p_wallet_address
    WHERE telegram_id = p_telegram_id;
  END IF;

  v_new_cft := GREATEST(0, v_current_cft - p_amount);
  v_farms := v_farms
    || jsonb_build_object('cft_balance', v_new_cft)
    || jsonb_build_object('last_withdrawal_ts', (EXTRACT(epoch FROM v_now) * 1000)::bigint)
    || jsonb_build_object('last_withdrawal_time', (EXTRACT(epoch FROM v_now) * 1000)::bigint);

  INSERT INTO public.withdrawals (
    telegram_id, username, full_name, wallet_address,
    amount, fee, net_amount, status, created_at
  ) VALUES (
    p_telegram_id::text, p_username, p_full_name, p_wallet_address,
    p_amount, p_fee, p_net_amount, 'pending', v_now
  )
  RETURNING * INTO v_withdrawal;

  UPDATE public.players
  SET hfc_balance = FLOOR(v_new_cft)::bigint,
      farms_data = v_farms,
      wallet_address = p_wallet_address,
      last_active = v_now
  WHERE telegram_id = p_telegram_id;

  RETURN jsonb_build_object(
    'ok', true,
    'withdrawal', to_jsonb(v_withdrawal),
    'new_cft_balance', v_new_cft,
    'last_withdrawal_time', (EXTRACT(epoch FROM v_now) * 1000)::bigint
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.submit_withdrawal_atomic(bigint, text, text, text, bigint, bigint, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.submit_withdrawal_atomic(bigint, text, text, text, bigint, bigint, bigint) FROM anon;
REVOKE EXECUTE ON FUNCTION public.submit_withdrawal_atomic(bigint, text, text, text, bigint, bigint, bigint) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.submit_withdrawal_atomic(bigint, text, text, text, bigint, bigint, bigint) TO service_role;
