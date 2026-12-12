-- ============================================================================
-- Crazy Farm - Web Arcade to Telegram Points Sync Migration
-- Run this in Supabase Dashboard -> SQL Editor
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.web_arcade_daily (
  telegram_id BIGINT NOT NULL,
  utc_date DATE NOT NULL,
  earned_points BIGINT NOT NULL DEFAULT 0,
  last_award_at TIMESTAMPTZ,
  PRIMARY KEY (telegram_id, utc_date)
);

ALTER TABLE public.web_arcade_daily ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.web_arcade_daily FROM PUBLIC;
REVOKE ALL ON TABLE public.web_arcade_daily FROM anon;
REVOKE ALL ON TABLE public.web_arcade_daily FROM authenticated;
GRANT ALL ON TABLE public.web_arcade_daily TO service_role;

CREATE OR REPLACE FUNCTION public.award_web_arcade_points(
  p_telegram_id BIGINT,
  p_username TEXT,
  p_full_name TEXT,
  p_game TEXT,
  p_amount BIGINT,
  p_daily_cap BIGINT DEFAULT 50000,
  p_cooldown_sec INTEGER DEFAULT 5
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'UTC')::date;
  v_player RECORD;
  v_daily RECORD;
  v_remaining BIGINT;
  v_awarded BIGINT;
  v_new_points BIGINT;
  v_new_daily BIGINT;
BEGIN
  IF p_telegram_id IS NULL OR p_telegram_id < 10000 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_telegram_id');
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_amount');
  END IF;

  -- 1. Lock or create player row
  SELECT telegram_id, points INTO v_player
  FROM public.players
  WHERE telegram_id = p_telegram_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.players (
      telegram_id, username, full_name, points, hfc_balance,
      user_level, is_vip, farms_data, last_active
    ) VALUES (
      p_telegram_id,
      COALESCE(NULLIF(TRIM(p_username), ''), 'Farmer'),
      COALESCE(NULLIF(TRIM(p_full_name), ''), 'Farmer'),
      0, 0, 1, false, '{}'::jsonb, now()
    )
    ON CONFLICT (telegram_id) DO NOTHING;

    SELECT telegram_id, points INTO v_player
    FROM public.players
    WHERE telegram_id = p_telegram_id
    FOR UPDATE;
  END IF;

  -- 2. Lock or create today's daily web cap row (UTC)
  INSERT INTO public.web_arcade_daily (telegram_id, utc_date, earned_points, last_award_at)
  VALUES (p_telegram_id, v_today, 0, NULL)
  ON CONFLICT (telegram_id, utc_date) DO NOTHING;

  SELECT earned_points, last_award_at INTO v_daily
  FROM public.web_arcade_daily
  WHERE telegram_id = p_telegram_id AND utc_date = v_today
  FOR UPDATE;

  -- 3. Cooldown check to prevent rapid-fire replay
  IF v_daily.last_award_at IS NOT NULL
     AND (now() - v_daily.last_award_at) < make_interval(secs => GREATEST(0, p_cooldown_sec)) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'cooldown',
      'awarded', 0,
      'daily_earned', v_daily.earned_points,
      'daily_cap', p_daily_cap,
      'new_points', COALESCE(v_player.points, 0)
    );
  END IF;

  -- 4. Enforce daily cap
  v_remaining := GREATEST(0, p_daily_cap - COALESCE(v_daily.earned_points, 0));
  v_awarded := LEAST(p_amount, v_remaining);

  IF v_awarded <= 0 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'daily_cap_reached',
      'awarded', 0,
      'daily_earned', v_daily.earned_points,
      'daily_cap', p_daily_cap,
      'new_points', COALESCE(v_player.points, 0)
    );
  END IF;

  -- 5. Atomically credit daily tracker + player points
  v_new_daily := COALESCE(v_daily.earned_points, 0) + v_awarded;
  v_new_points := COALESCE(v_player.points, 0) + v_awarded;

  UPDATE public.web_arcade_daily
  SET earned_points = v_new_daily,
      last_award_at = now()
  WHERE telegram_id = p_telegram_id AND utc_date = v_today;

  UPDATE public.players
  SET points = v_new_points,
      last_active = now()
  WHERE telegram_id = p_telegram_id;

  RETURN jsonb_build_object(
    'ok', true,
    'game', COALESCE(p_game, 'arcade'),
    'awarded', v_awarded,
    'daily_earned', v_new_daily,
    'daily_cap', p_daily_cap,
    'new_points', v_new_points
  );
END;
$$;

REVOKE ALL ON FUNCTION public.award_web_arcade_points(BIGINT, TEXT, TEXT, TEXT, BIGINT, BIGINT, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.award_web_arcade_points(BIGINT, TEXT, TEXT, TEXT, BIGINT, BIGINT, INTEGER) FROM anon;
REVOKE ALL ON FUNCTION public.award_web_arcade_points(BIGINT, TEXT, TEXT, TEXT, BIGINT, BIGINT, INTEGER) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.award_web_arcade_points(BIGINT, TEXT, TEXT, TEXT, BIGINT, BIGINT, INTEGER) TO service_role;
