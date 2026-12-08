-- ============================================================================
-- Atomic promo code redemption via PostgreSQL function
-- Solves Issue 5: counter increment + reward credit in ONE transaction
-- If ANY step fails, the entire operation rolls back automatically.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.redeem_promo_atomic(p_telegram_id bigint, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_promo record;
  v_player record;
  v_new_points bigint;
  v_new_cft numeric;
  v_farms_data jsonb;
  v_redeemed_promos jsonb;
  v_code_upper text := UPPER(TRIM(p_code));
BEGIN
  -- 1. Lock and fetch the promo code (prevents concurrent races)
  SELECT * INTO v_promo FROM public.promo_codes
  WHERE code = v_code_upper AND is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;

  IF v_promo.max_uses IS NOT NULL AND v_promo.current_uses >= v_promo.max_uses THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'max_uses');
  END IF;

  IF v_promo.expires_at IS NOT NULL AND v_promo.expires_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'expired');
  END IF;

  -- 2. Lock and fetch the player
  SELECT * INTO v_player FROM public.players
  WHERE telegram_id = p_telegram_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'player_not_found');
  END IF;

  v_farms_data := COALESCE(v_player.farms_data, '{}'::jsonb);
  v_redeemed_promos := COALESCE(v_farms_data->'redeemed_promos', '{}'::jsonb);

  -- 3. Check if already redeemed
  IF v_redeemed_promos ? v_code_upper THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_redeemed');
  END IF;

  -- 4. Calculate rewards (fall back to hfc_balance when farms_data.cft_balance is missing or empty)
  v_new_points := COALESCE(v_player.points, 0) + COALESCE(v_promo.reward_points, 0);
  v_new_cft := COALESCE(
    NULLIF(v_farms_data->>'cft_balance', '')::numeric,
    COALESCE(v_player.hfc_balance, 0)::numeric,
    0
  ) + COALESCE(v_promo.reward_cft, 0);

  -- 5. Increment promo counter
  UPDATE public.promo_codes
  SET current_uses = current_uses + 1
  WHERE code = v_promo.code;

  -- 6. Record redemption and update player
  v_redeemed_promos := v_redeemed_promos || jsonb_build_object(
    v_code_upper,
    (EXTRACT(epoch FROM now()) * 1000)::bigint
  );
  v_farms_data := v_farms_data
    || jsonb_build_object('redeemed_promos', v_redeemed_promos)
    || jsonb_build_object('cft_balance', v_new_cft);

  UPDATE public.players SET
    points = v_new_points,
    hfc_balance = FLOOR(v_new_cft)::bigint,
    farms_data = v_farms_data,
    last_active = now()
  WHERE telegram_id = p_telegram_id;

  -- 7. Return success
  RETURN jsonb_build_object(
    'ok', true,
    'reward_points', COALESCE(v_promo.reward_points, 0),
    'reward_cft', COALESCE(v_promo.reward_cft, 0),
    'new_points', v_new_points,
    'new_cft_balance', v_new_cft
  );
END;
$$;

-- ============================================================================
-- Restrict EXECUTE: only service_role may call this function.
-- Revoke from PUBLIC, anon, and authenticated to prevent direct abuse.
-- ============================================================================
REVOKE EXECUTE ON FUNCTION public.redeem_promo_atomic(bigint, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.redeem_promo_atomic(bigint, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.redeem_promo_atomic(bigint, text) FROM authenticated;
GRANT  EXECUTE ON FUNCTION public.redeem_promo_atomic(bigint, text) TO service_role;
