import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-web-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const DAILY_CAP_POINTS = 50_000;
const CLAIM_COOLDOWN_SEC = 5;
const SESSION_TTL_SEC = 7 * 24 * 60 * 60;

const GAME_MAX_BASE: Record<string, number> = {
  run: 72_000,
  puzzle: 44_000,
  battles: 5_000,
  floby: 27_000,
};

interface TgWidgetUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  auth_date: number;
  hash: string;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Verifies Telegram Login Widget payload using SHA-256(botToken) as the HMAC key.
 */
async function verifyTelegramLoginWidget(
  raw: Record<string, unknown>,
  botToken: string,
): Promise<TgWidgetUser | null> {
  if (!raw || typeof raw !== "object" || !botToken) return null;
  try {
    const id = Number(raw.id);
    const authDate = Number(raw.auth_date);
    const hash = String(raw.hash || "").toLowerCase();
    if (!Number.isInteger(id) || id < 10000 || !hash || hash.length !== 64) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (!authDate || nowSec - authDate > 86400 || authDate > nowSec + 300) {
      return null;
    }

    const allowedKeys = ["auth_date", "first_name", "id", "last_name", "photo_url", "username"];
    const entries: string[] = [];
    for (const key of allowedKeys.sort()) {
      const val = raw[key];
      if (val !== undefined && val !== null && String(val) !== "") {
        entries.push(`${key}=${String(val)}`);
      }
    }
    const dataCheckString = entries.join("\n");

    const enc = new TextEncoder();
    const secretHash = await crypto.subtle.digest("SHA-256", enc.encode(botToken));
    const secretKey = await crypto.subtle.importKey(
      "raw",
      secretHash,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sigBytes = await crypto.subtle.sign("HMAC", secretKey, enc.encode(dataCheckString));
    const calculatedHash = toHex(sigBytes);

    if (!constantTimeEqual(calculatedHash, hash)) {
      return null;
    }

    return {
      id,
      first_name: raw.first_name ? String(raw.first_name) : undefined,
      last_name: raw.last_name ? String(raw.last_name) : undefined,
      username: raw.username ? String(raw.username) : undefined,
      photo_url: raw.photo_url ? String(raw.photo_url) : undefined,
      auth_date: authDate,
      hash,
    };
  } catch {
    return null;
  }
}

async function signSessionToken(tgId: number, botToken: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(botToken),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = toHex(await crypto.subtle.sign("HMAC", key, enc.encode(`cf_web:${tgId}:${exp}`)));
  return `${tgId}.${exp}.${sig}`;
}

async function verifySessionToken(token: string, botToken: string): Promise<number | null> {
  if (!token || !botToken) return null;
  try {
    const parts = token.trim().split(".");
    if (parts.length !== 3) return null;
    const tgId = Number(parts[0]);
    const exp = Number(parts[1]);
    const sig = parts[2].toLowerCase();
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isInteger(tgId) || tgId < 10000 || !exp || exp < nowSec || sig.length !== 64) {
      return null;
    }

    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(botToken),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const expected = toHex(await crypto.subtle.sign("HMAC", key, enc.encode(`cf_web:${tgId}:${exp}`)));
    return constantTimeEqual(expected, sig) ? tgId : null;
  } catch {
    return null;
  }
}

function utcTodayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN") || "";

  if (!supabaseUrl || !serviceKey || !botToken) {
    return jsonResponse({ ok: false, error: "Server configuration incomplete" }, 500);
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
  }

  const action = String(body.action || "");

  // 1. LOGIN VIA TELEGRAM LOGIN WIDGET
  if (action === "web_login") {
    const authPayload = (body.auth && typeof body.auth === "object")
      ? (body.auth as Record<string, unknown>)
      : {};
    const user = await verifyTelegramLoginWidget(authPayload, botToken);
    if (!user) {
      return jsonResponse({ ok: false, error: "Invalid or expired Telegram Login signature" }, 401);
    }

    const username = (user.username || user.first_name || "Farmer").slice(0, 64);
    const fullName = ([user.first_name, user.last_name].filter(Boolean).join(" ") || username).slice(0, 80);

    const { data: existing, error: readErr } = await admin
      .from("players")
      .select("telegram_id, points, username, full_name")
      .eq("telegram_id", user.id)
      .maybeSingle();
    if (readErr) {
      return jsonResponse({ ok: false, error: readErr.message }, 500);
    }

    let farmPoints = Number(existing?.points || 0);
    if (!existing) {
      const { error: insErr } = await admin.from("players").insert({
        telegram_id: user.id,
        username,
        full_name: fullName,
        points: 0,
        hfc_balance: 0,
        user_level: 1,
        is_vip: false,
        farms_data: {},
        last_active: new Date().toISOString(),
      });
      if (insErr) {
        return jsonResponse({ ok: false, error: insErr.message }, 500);
      }
      farmPoints = 0;
    }

    let dailyEarned = 0;
    const { data: dailyRow } = await admin
      .from("web_arcade_daily")
      .select("earned_points")
      .eq("telegram_id", user.id)
      .eq("utc_date", utcTodayStr())
      .maybeSingle();
    if (dailyRow) {
      dailyEarned = Number(dailyRow.earned_points || 0);
    }

    const sessionToken = await signSessionToken(user.id, botToken);
    return jsonResponse({
      ok: true,
      session_token: sessionToken,
      user: {
        id: user.id,
        username: user.username || "",
        full_name: fullName,
        photo_url: user.photo_url || "",
      },
      farm_points: farmPoints,
      daily_earned: dailyEarned,
      daily_cap: DAILY_CAP_POINTS,
    });
  }

  // All subsequent actions require valid signed web session
  const sessionHeader = req.headers.get("x-web-session") || "";
  const tgId = await verifySessionToken(sessionHeader, botToken);
  if (!tgId) {
    return jsonResponse({ ok: false, reason: "session_expired", error: "Please log in with Telegram again" }, 401);
  }

  // 2. GET BALANCE & DAILY SYNC STATUS
  if (action === "get_balance") {
    const [{ data: player, error: pErr }, { data: dailyRow }] = await Promise.all([
      admin.from("players").select("points, username, full_name").eq("telegram_id", tgId).maybeSingle(),
      admin.from("web_arcade_daily").select("earned_points").eq("telegram_id", tgId).eq("utc_date", utcTodayStr()).maybeSingle(),
    ]);
    if (pErr) {
      return jsonResponse({ ok: false, error: pErr.message }, 500);
    }
    return jsonResponse({
      ok: true,
      farm_points: Number(player?.points || 0),
      daily_earned: Number(dailyRow?.earned_points || 0),
      daily_cap: DAILY_CAP_POINTS,
    });
  }

  // 3. CLAIM GAME REWARD INTO TELEGRAM ACCOUNT
  if (action === "claim_game_reward") {
    const game = String(body.game || "").trim();
    const maxBase = GAME_MAX_BASE[game];
    if (!maxBase) {
      return jsonResponse({ ok: false, error: "Unsupported game key" }, 400);
    }

    const base = Math.max(100, Math.min(maxBase, Math.floor(Number(body.base_reward) || 0)));
    const doubled = Boolean(body.doubled);
    const requestedAmount = Math.min(DAILY_CAP_POINTS, doubled ? base * 2 : base);

    const { data, error: rpcErr } = await admin.rpc("award_web_arcade_points", {
      p_telegram_id: tgId,
      p_username: String(body.username || "").slice(0, 64),
      p_full_name: String(body.full_name || "").slice(0, 80),
      p_game: game,
      p_amount: requestedAmount,
      p_daily_cap: DAILY_CAP_POINTS,
      p_cooldown_sec: CLAIM_COOLDOWN_SEC,
    });

    if (rpcErr) {
      return jsonResponse({ ok: false, reason: "db_error", error: rpcErr.message }, 500);
    }

    const res = (typeof data === "object" && data !== null) ? (data as Record<string, unknown>) : { ok: false };
    if (!res.ok) {
      return jsonResponse({
        ok: false,
        reason: String(res.reason || "rejected"),
        awarded: 0,
        daily_earned: Number(res.daily_earned || 0),
        daily_cap: Number(res.daily_cap || DAILY_CAP_POINTS),
        farm_points: Number(res.new_points || 0),
      });
    }

    return jsonResponse({
      ok: true,
      awarded: Number(res.awarded || 0),
      multiplier: doubled ? 2 : 1,
      daily_earned: Number(res.daily_earned || 0),
      daily_cap: Number(res.daily_cap || DAILY_CAP_POINTS),
      farm_points: Number(res.new_points || 0),
    });
  }

  return jsonResponse({ ok: false, error: "Unknown action" }, 400);
});
