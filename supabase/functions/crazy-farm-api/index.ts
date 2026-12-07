import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-telegram-init-data, x-bot-timestamp, x-bot-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const WITHDRAW_MIN = 2000;
const WITHDRAW_MAX = 5000;
const WITHDRAW_FEE = 70;
const WITHDRAW_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;
const REFERRAL_REWARD_CFT = 20;

interface TgUser {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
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

async function verifyTelegramInitData(initDataRaw: string, botToken: string): Promise<TgUser | null> {
  if (!initDataRaw || !botToken) return null;
  try {
    const params = new URLSearchParams(initDataRaw);
    const hash = (params.get("hash") || "").toLowerCase();
    if (!hash || hash.length !== 64) return null;

    const authDate = Number(params.get("auth_date") || 0);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!authDate || nowSec - authDate > 86400 || authDate > nowSec + 300) {
      return null;
    }

    const entries: string[] = [];
    params.forEach((val, key) => {
      if (key !== "hash") entries.push(`${key}=${val}`);
    });
    entries.sort();
    const dataCheckString = entries.join("\n");

    const enc = new TextEncoder();
    const webAppKey = await crypto.subtle.importKey(
      "raw",
      enc.encode("WebAppData"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const secretBytes = await crypto.subtle.sign("HMAC", webAppKey, enc.encode(botToken));
    const secretKey = await crypto.subtle.importKey(
      "raw",
      secretBytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sigBytes = await crypto.subtle.sign("HMAC", secretKey, enc.encode(dataCheckString));
    const calculatedHash = toHex(sigBytes);

    if (!constantTimeEqual(calculatedHash, hash)) {
      return null;
    }

    const userRaw = params.get("user");
    if (!userRaw) return null;
    const user = JSON.parse(userRaw) as TgUser;
    if (!user || !Number.isInteger(user.id) || user.id < 10000) {
      return null;
    }
    return user;
  } catch {
    return null;
  }
}

async function verifyBotSignature(req: Request, botToken: string): Promise<boolean> {
  if (!botToken) return false;
  try {
    const tsHeader = req.headers.get("x-bot-timestamp") || "";
    const sigHeader = (req.headers.get("x-bot-signature") || "").toLowerCase();
    const ts = Number(tsHeader);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!ts || Math.abs(nowSec - ts) > 300 || !sigHeader || sigHeader.length !== 64) {
      return false;
    }

    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(botToken),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const expected = toHex(await crypto.subtle.sign("HMAC", key, enc.encode(`bot:${tsHeader}`)));
    return constantTimeEqual(expected, sigHeader);
  } catch {
    return false;
  }
}

function isValidTonWallet(addr: string): boolean {
  const s = (addr || "").trim();
  if (s.length === 0) return false;
  // User-friendly TON address: 2-char tag (EQ/UQ/0Q/kQ) + 46 base64url chars (48 total)
  if (/^(EQ|UQ|0Q|kQ)[A-Za-z0-9_-]{46}$/.test(s)) return true;
  // Raw TON address: workchain (-1 or 0 or 1) + ":" + 64 hex chars
  if (/^(-1|0|1):[0-9a-fA-F]{64}$/.test(s)) return true;
  return false;
}

// TON Base64URL decoder to raw bytes
function decodeBase64Url(str: string): Uint8Array | null {
  try {
    let b64 = str.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

// CRC16-CCITT algorithm for TON (polynomial 0x1021, initial value 0x0000)
function crc16Ton(bytes: Uint8Array): number {
  let poly = 0x1021;
  let crc = 0x0000;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ poly) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc & 0xffff;
}

function validateTonChecksum(address: string): boolean {
  const s = address.trim();
  // Raw format (-1:hex64 or 0:hex64) has no checksum
  if (/^(-1|0|1):[0-9a-fA-F]{64}$/.test(s)) return true;

  // Must be 48-char Base64URL string starting with valid prefix
  if (!/^(EQ|UQ|0Q|kQ)[A-Za-z0-9_-]{46}$/.test(s)) return false;

  const bytes = decodeBase64Url(s);
  // User-friendly TON address MUST decode to exactly 36 bytes (1 tag + 1 chain + 32 account + 2 crc)
  if (!bytes || bytes.length !== 36) return false;

  const dataPart = bytes.subarray(0, 34);
  const expectedCrc = (bytes[34] << 8) | bytes[35];
  const actualCrc = crc16Ton(dataPart);

  return actualCrc === expectedCrc;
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

  // ==================== BOT-AUTHENTICATED ACTIONS ====================
  if (action.startsWith("bot_") || action === "admin_audit") {
    const isBot = await verifyBotSignature(req, botToken);
    if (!isBot) {
      return jsonResponse({ ok: false, error: "Unauthorized bot signature" }, 401);
    }

    if (action === "bot_sync_profile") {
      const userId = Number(body.telegram_id);
      if (!Number.isInteger(userId) || userId < 10000) {
        return jsonResponse({ ok: false, error: "Invalid telegram_id" }, 400);
      }
      const username = String(body.username || "Farmer").slice(0, 64);
      const fullName = String(body.full_name || username || "Farmer").slice(0, 80);

      // Use explicit update/insert instead of upsert to avoid PostgREST 400 errors
      const { data: existingBotPlayer } = await admin
        .from("players")
        .select("telegram_id")
        .eq("telegram_id", userId)
        .maybeSingle();

      if (existingBotPlayer) {
        const { error } = await admin.from("players")
          .update({ username, full_name: fullName, last_active: new Date().toISOString() })
          .eq("telegram_id", userId);
        if (error) return jsonResponse({ ok: false, error: error.message }, 500);
      } else {
        const { error } = await admin.from("players").insert({
          telegram_id: userId,
          username,
          full_name: fullName,
          points: 0,
          hfc_balance: 0,
          user_level: 1,
          is_vip: false,
          farms_data: {},
          last_active: new Date().toISOString(),
        });
        if (error) return jsonResponse({ ok: false, error: error.message }, 500);
      }
      return jsonResponse({ ok: true });
    }

    if (action === "bot_record_referral") {
      const inviterId = Number(body.inviter_id);
      const newUserId = Number(body.new_user_id);
      if (!Number.isInteger(inviterId) || !Number.isInteger(newUserId) || inviterId < 10000 || newUserId < 10000 || inviterId === newUserId) {
        return jsonResponse({ ok: false, error: "Invalid referral IDs" }, 400);
      }

      const { data: inviter } = await admin
        .from("players")
        .select("farms_data, hfc_balance")
        .eq("telegram_id", inviterId)
        .maybeSingle();

      if (!inviter) {
        return jsonResponse({ ok: true, credited: false, reason: "Inviter not found" });
      }

      const fd = (typeof inviter.farms_data === "object" && inviter.farms_data !== null)
        ? { ...(inviter.farms_data as Record<string, unknown>) }
        : {};
      const referred = Array.isArray(fd.referred_users) ? [...fd.referred_users] : [];
      if (referred.includes(newUserId) || referred.includes(String(newUserId))) {
        return jsonResponse({ ok: true, credited: false, invited_friends_count: Number(fd.invited_friends_count || referred.length) });
      }

      referred.push(newUserId);
      fd.referred_users = referred;
      fd.invited_friends_count = Math.max(Number(fd.invited_friends_count || 0), referred.length);

      const curCft = Number(fd.cft_balance !== undefined ? fd.cft_balance : (inviter.hfc_balance || 0));
      const newCft = curCft + REFERRAL_REWARD_CFT;
      fd.cft_balance = newCft;

      const { data: updated, error } = await admin
        .from("players")
        .update({ hfc_balance: Math.floor(newCft), farms_data: fd })
        .eq("telegram_id", inviterId)
        .select();

      if (error) return jsonResponse({ ok: false, error: error.message }, 500);
      if (!updated || updated.length === 0) {
        return jsonResponse({ ok: false, error: "Inviter row not found for update" }, 500);
      }
      return jsonResponse({
        ok: true,
        credited: true,
        new_cft: newCft,
        invited_friends_count: fd.invited_friends_count,
      });
    }

    if (action === "admin_audit") {
      // Only select fields the bot actually needs to minimize memory usage and avoid limits.
      // bot.py only needs telegram_id, full_name, farms_data (for mining timestamps), and username.
      const [{ data: players }, { data: withdrawals }] = await Promise.all([
        admin.from("players")
          .select("telegram_id, username, full_name, user_level, is_vip, farms_data, hfc_balance, last_active")
          .order("last_active", { ascending: false })
          .limit(500),
        admin.from("withdrawals")
          .select("id, telegram_id, amount, status, created_at")
          .order("created_at", { ascending: false })
          .limit(200),
      ]);
      return jsonResponse({ ok: true, players: players || [], withdrawals: withdrawals || [] });
    }

    return jsonResponse({ ok: false, error: "Unknown bot action" }, 400);
  }

  // ==================== PLAYER-AUTHENTICATED ACTIONS (TELEGRAM INITDATA REQUIRED) ====================
  const initDataRaw = req.headers.get("x-telegram-init-data") || "";
  const tgUser = await verifyTelegramInitData(initDataRaw, botToken);
  if (!tgUser) {
    return jsonResponse({ ok: false, error: "Unauthorized: Valid Telegram WebApp initData required" }, 401);
  }

  const tgId = tgUser.id;
  const tgUsername = tgUser.username || tgUser.first_name || "Farmer";
  const tgFullName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(" ") || tgUsername;

  // 1. LOAD PROFILE
  if (action === "load_profile") {
    const { data, error } = await admin
      .from("players")
      .select("*")
      .eq("telegram_id", tgId)
      .maybeSingle();

    if (error) return jsonResponse({ ok: false, error: error.message }, 500);
    return jsonResponse({ ok: true, player: data || null });
  }

  // 2. SYNC PROGRESS
  if (action === "sync_progress") {
    // Hard server-side caps — never trust client-provided points/level/CFT
    const MAX_POINTS = 10_000_000;
    const MAX_LEVEL = 100;
    const MAX_CFT = 10_000_000;
    const MAX_POINTS_DELTA = 200_000;   // per-request points cap (covers mission/TON rewards)
    const MAX_LEVEL_DELTA = 1;
    const MAX_CFT_DELTA = 500;
    const SYNC_COOLDOWN_MS = 10_000;    // min 10s between syncs (anti-spam)

    const reqPoints = Math.min(Math.max(0, Math.floor(Number(body.points) || 0)), MAX_POINTS);
    const reqLevel = Math.min(Math.max(1, Math.floor(Number(body.user_level) || 1)), MAX_LEVEL);
    const reqWallet = typeof body.wallet_address === "string" ? body.wallet_address.trim() : "";
    const reqFarms = (typeof body.farms_data === "object" && body.farms_data !== null && !Array.isArray(body.farms_data))
      ? { ...(body.farms_data as Record<string, unknown>) }
      : {};
    const reqCft = Math.min(Math.max(0, Number(reqFarms.cft_balance ?? body.hfc_balance ?? 0) || 0), MAX_CFT);
    const customName = typeof body.custom_name === "string" ? body.custom_name.trim().slice(0, 40) : "";

    if (reqWallet) {
      if (!isValidTonWallet(reqWallet) || !validateTonChecksum(reqWallet)) {
        return jsonResponse({ ok: false, error: "Invalid TON wallet format" }, 400);
      }
      const { data: walletOwner } = await admin
        .from("players")
        .select("telegram_id")
        .eq("wallet_address", reqWallet)
        .neq("telegram_id", tgId)
        .maybeSingle();
      if (walletOwner) {
        return jsonResponse({ ok: false, error: "Anti-Sybil: Wallet already linked to another account" }, 409);
      }
    }

    const { data: existing } = await admin
      .from("players")
      .select("*")
      .eq("telegram_id", tgId)
      .maybeSingle();

    const oldFarms = (existing && typeof existing.farms_data === "object" && existing.farms_data !== null)
      ? (existing.farms_data as Record<string, unknown>)
      : {};

    // ---- Anti-spam cooldown: reject rapid-fire syncs (existing accounts only) ----
    const lastSyncTs = Number(oldFarms.last_sync_ts || 0);
    if (existing && lastSyncTs > 0 && (Date.now() - lastSyncTs) < SYNC_COOLDOWN_MS) {
      return jsonResponse({
        ok: false,
        reason: "sync_cooldown",
        error: "Sync too frequent, please wait a moment",
      }, 429);
    }

    const oldPts = Number(existing?.points) || 0;
    const oldCft = Number(oldFarms.cft_balance !== undefined ? oldFarms.cft_balance : (existing?.hfc_balance || 0));
    const oldLvl = Number(existing?.user_level) || 1;

    // ---- is_vip is SERVER-owned: never trust the client flag ----
    const finalIsVip = existing ? Boolean(existing.is_vip) : false;

    // Enforce deltas so client can't inflate values beyond reasonable gameplay
    let finalPoints = oldPts;
    if (reqPoints <= oldPts + MAX_POINTS_DELTA) finalPoints = reqPoints;
    else finalPoints = oldPts + MAX_POINTS_DELTA;

    let finalLevel = oldLvl;
    if (reqLevel <= oldLvl + MAX_LEVEL_DELTA) finalLevel = reqLevel;
    else finalLevel = oldLvl + MAX_LEVEL_DELTA;

    let finalCft = oldCft;
    if (reqCft <= oldCft + MAX_CFT_DELTA) finalCft = reqCft;
    else finalCft = oldCft + MAX_CFT_DELTA;

    // Preserve server-credited CFT (e.g. referrals) and prevent stale-tab overwriting after withdrawal
    const serverLastWithdrawTs = Number(oldFarms.last_withdrawal_ts || 0);
    const clientLastWithdrawTs = Number(reqFarms.last_withdrawal_time || 0);
    if (serverLastWithdrawTs > clientLastWithdrawTs) {
      finalCft = oldCft;
    } else {
      if (finalCft - oldCft > MAX_CFT_DELTA) finalCft = oldCft;
      finalCft = Math.max(finalCft, oldCft);
    }

    // New player limits — never allow a fresh account to start with inflated values
    if (!existing) {
      if (finalPoints > 10_000) finalPoints = 10_000;
      if (finalCft > 0) finalCft = 0;
      if (finalLevel > 1) finalLevel = 1;
    }

    // Preserve server-owned referral & promo fields
    const referredUsers = Array.isArray(oldFarms.referred_users) ? oldFarms.referred_users : [];
    reqFarms.referred_users = referredUsers;
    reqFarms.invited_friends_count = Math.max(Number(oldFarms.invited_friends_count || 0), referredUsers.length);
    reqFarms.cft_balance = finalCft;
    if (oldFarms.referred_by) reqFarms.referred_by = oldFarms.referred_by;
    if (oldFarms.redeemed_promos) reqFarms.redeemed_promos = oldFarms.redeemed_promos;
    if (oldFarms.last_withdrawal_ts) reqFarms.last_withdrawal_ts = oldFarms.last_withdrawal_ts;

    const payload: Record<string, unknown> = {
      telegram_id: tgId,
      username: tgUsername,
      full_name: customName || tgFullName,
      points: finalPoints,
      hfc_balance: Math.floor(finalCft),
      user_level: finalLevel,
      is_vip: reqIsVip,
      farms_data: reqFarms,
      wallet_address: reqWallet || (existing?.wallet_address || ""),
      last_active: new Date().toISOString(),
    };

        // Use update or insert explicitly instead of upsert to avoid PostgREST 400 errors
    // (the original issue that prompted the 2026-12-05 RLS lockdown).
    if (existing) {
      // Player exists — update the complete row to never wipe constrained fields.
      const { error } = await admin.from("players").update(payload).eq("telegram_id", tgId);
      if (error) return jsonResponse({ ok: false, error: error.message }, 500);
    } else {
      // New player — insert the complete row.
      const { error } = await admin.from("players").insert(payload);
      if (error) return jsonResponse({ ok: false, error: error.message }, 500);
    }

    return jsonResponse({
      ok: true,
      points: finalPoints,
      cft_balance: finalCft,
      user_level: finalLevel,
      invited_friends_count: reqFarms.invited_friends_count,
    });
  }

  // 3. RECORD REFERRAL
  if (action === "record_referral") {
    const inviterId = Number(body.inviter_id);
    if (!Number.isInteger(inviterId) || inviterId < 10000 || inviterId === tgId) {
      return jsonResponse({ ok: false, error: "Invalid inviter_id" }, 400);
    }

    const [{ data: me }, { data: inviter }] = await Promise.all([
      admin.from("players").select("user_level, farms_data, hfc_balance").eq("telegram_id", tgId).maybeSingle(),
      admin.from("players").select("farms_data, hfc_balance").eq("telegram_id", inviterId).maybeSingle(),
    ]);

    const myFarms = (me && typeof me.farms_data === "object" && me.farms_data !== null)
      ? { ...(me.farms_data as Record<string, unknown>) }
      : {};

    if (myFarms.referred_by) {
      return jsonResponse({ ok: true, credited: false, reason: "Already referred" });
    }
    if (me && Number(me.user_level || 1) > 2) {
      return jsonResponse({ ok: true, credited: false, reason: "Existing progressed account" });
    }
    if (!inviter) {
      return jsonResponse({ ok: true, credited: false, reason: "Inviter not found" });
    }

    const invFarms = (typeof inviter.farms_data === "object" && inviter.farms_data !== null)
      ? { ...(inviter.farms_data as Record<string, unknown>) }
      : {};
    const referred = Array.isArray(invFarms.referred_users) ? [...invFarms.referred_users] : [];

    let inviterCredited = false;
    if (!referred.includes(tgId) && !referred.includes(String(tgId))) {
      referred.push(tgId);
      invFarms.referred_users = referred;
      invFarms.invited_friends_count = Math.max(Number(invFarms.invited_friends_count || 0), referred.length);
      const invCft = Number(invFarms.cft_balance !== undefined ? invFarms.cft_balance : (inviter.hfc_balance || 0)) + REFERRAL_REWARD_CFT;
      invFarms.cft_balance = invCft;

      const { error } = await admin
        .from("players")
        .update({ hfc_balance: Math.floor(invCft), farms_data: invFarms })
        .eq("telegram_id", inviterId);
      if (error) {
        console.error("[record_referral] Failed to credit inviter:", error.message);
        return jsonResponse({ ok: false, error: "db_error", detail: error.message }, 500);
      }
      inviterCredited = true;
    }

    // Credit +20 CFT welcome bonus to new user
    const myOldCft = Number(myFarms.cft_balance !== undefined ? myFarms.cft_balance : (me?.hfc_balance || 0));
    const myNewCft = myOldCft + REFERRAL_REWARD_CFT;
    myFarms.referred_by = inviterId;
    myFarms.cft_balance = myNewCft;

    const newPlayerData = {
        telegram_id: tgId,
        username: tgUsername,
        full_name: tgFullName,
        hfc_balance: Math.floor(myNewCft),
        farms_data: myFarms,
        last_active: new Date().toISOString(),
      };

      // Use explicit update/insert instead of upsert to avoid PostgREST 400 errors
      if (me) {
        const { error } = await admin.from("players")
          .update({ hfc_balance: newPlayerData.hfc_balance, farms_data: newPlayerData.farms_data, last_active: newPlayerData.last_active })
          .eq("telegram_id", tgId);
        if (error) {
          console.error("[record_referral] Failed to update new player:", error.message);
          return jsonResponse({ ok: false, error: "db_error", detail: error.message }, 500);
        }
      } else {
        const { error } = await admin.from("players").insert(newPlayerData);
        if (error) {
          console.error("[record_referral] Failed to create new player:", error.message);
          return jsonResponse({ ok: false, error: "db_error", detail: error.message }, 500);
        }
      }

    return jsonResponse({ ok: true, credited: inviterCredited, new_cft_balance: myNewCft });
  }

  // 4. SUBMIT WITHDRAWAL
  if (action === "submit_withdrawal") {
    const amount = Math.floor(Number(body.amount) || 0);
    const walletAddress = typeof body.wallet_address === "string" ? body.wallet_address.trim() : "";

    if (amount < WITHDRAW_MIN || amount > WITHDRAW_MAX) {
      return jsonResponse({ ok: false, error: `Withdrawal amount must be between ${WITHDRAW_MIN} and ${WITHDRAW_MAX} CFT` }, 400);
    }
    if (!isValidTonWallet(walletAddress) || !validateTonChecksum(walletAddress)) {
      return jsonResponse({ ok: false, error: "Invalid TON wallet address" }, 400);
    }

    const { data: player, error: pErr } = await admin
      .from("players")
      .select("*")
      .eq("telegram_id", tgId)
      .maybeSingle();

    if (pErr || !player) {
      return jsonResponse({ ok: false, error: "Player account not found" }, 404);
    }
    if (Number(player.user_level || 1) < 5) {
      return jsonResponse({ ok: false, error: `Main Farm Level 5+ required (current: Lv.${player.user_level || 1})` }, 403);
    }

    const pFarms = (typeof player.farms_data === "object" && player.farms_data !== null)
      ? { ...(player.farms_data as Record<string, unknown>) }
      : {};
    if (Object.keys(pFarms).length === 0) {
      return jsonResponse({ ok: false, error: "No verified gameplay history found" }, 403);
    }

    // Ensure wallet isn't owned by another account
    const { data: otherWalletPlayer } = await admin
      .from("players")
      .select("telegram_id")
      .eq("wallet_address", walletAddress)
      .neq("telegram_id", tgId)
      .maybeSingle();
    if (otherWalletPlayer) {
      return jsonResponse({ ok: false, error: "This TON wallet is linked to another account" }, 409);
    }

    const { data: otherWithdrawalWallet } = await admin
      .from("withdrawals")
      .select("id")
      .eq("wallet_address", walletAddress)
      .neq("telegram_id", String(tgId))
      .neq("status", "rejected")
      .limit(1);
    if (otherWithdrawalWallet && otherWithdrawalWallet.length > 0) {
      return jsonResponse({ ok: false, error: "This wallet is already associated with another withdrawal account" }, 409);
    }

    // 3-day cooldown check on server
    const cutoffIso = new Date(Date.now() - WITHDRAW_COOLDOWN_MS).toISOString();
    const { data: recentWithdrawals } = await admin
      .from("withdrawals")
      .select("id, created_at")
      .eq("telegram_id", String(tgId))
      .neq("status", "rejected")
      .gte("created_at", cutoffIso)
      .limit(1);
    if (recentWithdrawals && recentWithdrawals.length > 0) {
      return jsonResponse({ ok: false, error: "Withdrawal cooldown active: 1 withdrawal per 3 days" }, 429);
    }

    const currentCft = Number(pFarms.cft_balance !== undefined ? pFarms.cft_balance : (player.hfc_balance || 0));
    if (currentCft < amount) {
      return jsonResponse({ ok: false, error: `Insufficient CFT balance (${currentCft.toFixed(2)} < ${amount})` }, 400);
    }

    const newCft = Math.max(0, currentCft - amount);
    const nowTs = Date.now();
    pFarms.cft_balance = newCft;
    pFarms.last_withdrawal_ts = nowTs;
    pFarms.last_withdrawal_time = nowTs;

    // Atomic guard: only update if hfc_balance is still >= amount (prevents double-spend race)
    const { data: updatedRows, error: updErr } = await admin
      .from("players")
      .update({
        wallet_address: walletAddress,
        hfc_balance: Math.floor(newCft),
        farms_data: pFarms,
        last_active: new Date().toISOString(),
      })
      .eq("telegram_id", tgId)
      .gte("hfc_balance", amount)
      .select();

    if (updErr) {
      return jsonResponse({ ok: false, error: updErr.message }, 500);
    }
    if (!updatedRows || updatedRows.length === 0) {
      // Another request already deducted the balance — reject this one
      return jsonResponse({ ok: false, error: "Balance changed (concurrent withdrawal). Please try again." }, 409);
    }

    const netAmount = amount - WITHDRAW_FEE;
    const withdrawalRow = {
      telegram_id: String(tgId),
      username: tgUsername,
      full_name: tgFullName,
      wallet_address: walletAddress,
      amount,
      fee: WITHDRAW_FEE,
      net_amount: netAmount,
      status: "pending",
      created_at: new Date().toISOString(),
    };

    const { data: insertedW, error: insErr } = await admin
      .from("withdrawals")
      .insert(withdrawalRow)
      .select()
      .single();

    if (insErr) {
      // Rollback balance and wallet on failure
      pFarms.cft_balance = currentCft;
      const oldWallet = player.wallet_address || "";
      await admin
        .from("players")
        .update({ hfc_balance: Math.floor(currentCft), farms_data: pFarms, wallet_address: oldWallet })
        .eq("telegram_id", tgId);
      return jsonResponse({ ok: false, error: insErr.message }, 500);
    }

    return jsonResponse({
      ok: true,
      withdrawal: insertedW || withdrawalRow,
      new_cft_balance: newCft,
      last_withdrawal_time: nowTs,
    });
  }

  // 5. GET WITHDRAWALS
  if (action === "get_withdrawals") {
    const { data, error } = await admin
      .from("withdrawals")
      .select("*")
      .eq("telegram_id", String(tgId))
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) return jsonResponse({ ok: false, error: error.message }, 500);
    return jsonResponse({ ok: true, withdrawals: data || [] });
  }

  // 6. REDEEM PROMO CODE
  if (action === "redeem_promo") {
    const code = String(body.code || "").trim().toUpperCase();
    if (!code) return jsonResponse({ ok: false, error: "Invalid promo code" }, 400);

    const { data: promo, error: promoErr } = await admin
      .from("promo_codes")
      .select("*")
      .eq("code", code)
      .eq("is_active", true)
      .maybeSingle();

    console.log("[redeem_promo] code=", code, "promoErr=", promoErr?.message, "promoFound=", !!promo);

    if (promoErr) return jsonResponse({ ok: false, reason: "db_error", error: promoErr.message }, 500);
    if (!promo) {
      // Distinguish "code doesn't exist at all" vs "exists but not active"
      const { data: anyRow } = await admin.from("promo_codes").select("code").eq("code", code).maybeSingle();
      const existsInactive = !!anyRow;
      return jsonResponse({ ok: false, reason: "invalid", detail: existsInactive ? "inactive" : "not_found" });
    }
    if (promo.max_uses && Number(promo.current_uses || 0) >= Number(promo.max_uses)) {
      return jsonResponse({ ok: false, reason: "max_uses" });
    }
    if (promo.expires_at && new Date(promo.expires_at) < new Date()) {
      return jsonResponse({ ok: false, reason: "expired" });
    }

    // Read the FULL existing row so the credit below is a complete,
    // valid row (mirrors sync_progress) and we never wipe a field.
    const { data: player, error: playerErr } = await admin
      .from("players")
      .select("*")
      .eq("telegram_id", tgId)
      .maybeSingle();

    if (playerErr) return jsonResponse({ ok: false, reason: "db_error", error: playerErr.message }, 500);

    const pFarms = (player && typeof player.farms_data === "object" && player.farms_data !== null)
      ? { ...(player.farms_data as Record<string, unknown>) }
      : {};
    const redeemed = (typeof pFarms.redeemed_promos === "object" && pFarms.redeemed_promos !== null)
      ? { ...(pFarms.redeemed_promos as Record<string, number>) }
      : {};

    if (redeemed[code]) {
      return jsonResponse({ ok: false, reason: "already_redeemed" });
    }

    const rewardPts = Number(promo.reward_points) || 0;
    const rewardCft = Number(promo.reward_cft) || 0;

    // ATOMIC USE-COUNTER (Optimistic Concurrency Control):
    // Only increment if current_uses still equals the value we read.
    // If another request consumed a use in between, .eq("current_uses", ...)
    // matches zero rows → we detect the race and reject gracefully.
    const { data: bumpedRows, error: useErr } = await admin
      .from("promo_codes")
      .update({ current_uses: Number(promo.current_uses || 0) + 1 })
      .eq("code", code)
      .eq("is_active", true)
      .eq("current_uses", Number(promo.current_uses || 0))
      .select("id");

    if (useErr) {
      console.error("promo current_uses bump failed:", useErr.message);
      return jsonResponse({ ok: false, reason: "db_error", error: useErr.message }, 500);
    }
    if (!bumpedRows || bumpedRows.length === 0) {
      // Another request incremented the counter concurrently.
      // Re-read the promo to see if we're now over the cap.
      const { data: freshPromo } = await admin
        .from("promo_codes").select("current_uses, max_uses").eq("code", code).maybeSingle();
      if (freshPromo?.max_uses && Number(freshPromo.current_uses) >= Number(freshPromo.max_uses)) {
        return jsonResponse({ ok: false, reason: "max_uses" });
      }
      return jsonResponse({ ok: false, reason: "concurrent_use", detail: "Another redemption in progress, please retry" }, 409);
    }

    // Grant the reward.
    redeemed[code] = Date.now();
    pFarms.redeemed_promos = redeemed;

    const newPoints = (Number(player?.points) || 0) + rewardPts;
    const oldCft = Number(pFarms.cft_balance !== undefined ? pFarms.cft_balance : (player?.hfc_balance || 0));
    const newCft = oldCft + rewardCft;
    pFarms.cft_balance = newCft;

    // Build a COMPLETE field set (like sync_progress) so we never null a
    // constrained column. Use a plain update/insert instead of an
    // on-conflict upsert — that mechanism is what was 400-ing in PostgREST.
    const creditFields: Record<string, unknown> = {
      username: player?.username || tgUsername,
      full_name: player?.full_name || tgFullName,
      points: newPoints,
      hfc_balance: Math.floor(newCft),
      user_level: player?.user_level ?? 1,
      is_vip: player?.is_vip ?? false,
      wallet_address: player?.wallet_address ?? "",
      farms_data: pFarms,
      last_active: new Date().toISOString(),
    };

    let creditErr: Error | null = null;
    if (player) {
      const { error } = await admin.from("players").update(creditFields).eq("telegram_id", tgId);
      creditErr = error;
    } else {
      const { error } = await admin.from("players").insert({ telegram_id: tgId, ...creditFields });
      creditErr = error;
    }

    if (creditErr) {
      console.error("[redeem_promo] credit FAILED:", creditErr.message);
      // Roll back the use-counter so a failed grant does not burn a use.
      const { error: rbErr } = await admin
        .from("promo_codes")
        .update({ current_uses: Number(promo.current_uses || 0) })
        .eq("code", code);
      if (rbErr) console.error("[redeem_promo] counter rollback failed:", rbErr.message);
      return jsonResponse({ ok: false, reason: "db_error", error: creditErr.message }, 500);
    }
    console.log("[redeem_promo] credit OK");

    return jsonResponse({
      ok: true,
      reward_points: rewardPts,
      reward_cft: rewardCft,
      new_points: newPoints,
      new_cft_balance: newCft,
    });
  }

  // 7. UPDATE NICKNAME
  if (action === "update_nickname") {
    const cleanName = String(body.full_name || "").trim().slice(0, 40);
    if (!cleanName) return jsonResponse({ ok: false, error: "Empty nickname" }, 400);

    const { error } = await admin
      .from("players")
      .update({ full_name: cleanName })
      .eq("telegram_id", tgId);
    if (error) return jsonResponse({ ok: false, error: error.message }, 500);
    return jsonResponse({ ok: true, full_name: cleanName });
  }

  return jsonResponse({ ok: false, error: "Unknown action" }, 400);
});
