-- ============================================================================
-- Bot Webhook Idempotency Table
-- Prevents double-processing of Telegram updates if Telegram retries a webhook
-- delivery (which can happen if our initial response took too long or failed).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.bot_processed_updates (
    update_id BIGINT PRIMARY KEY,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index to quickly clean up old updates (optional maintenance)
CREATE INDEX IF NOT EXISTS idx_bot_processed_updates_time ON public.bot_processed_updates(processed_at);

-- Revoke all table access from untrusted roles
REVOKE ALL ON public.bot_processed_updates FROM PUBLIC;
REVOKE ALL ON public.bot_processed_updates FROM anon;
REVOKE ALL ON public.bot_processed_updates FROM authenticated;
GRANT INSERT, SELECT, DELETE ON public.bot_processed_updates TO service_role;
