import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// ============================================================================
// Crazy Farm - Telegram Bot Webhook (replaces the polling bot.py)
//
// Telegram PUSHES every update (/start, callback queries) to this URL, so the
// bot works 24/7 on Supabase - no polling server, no 5-hour sleeps.
//
// Faithful port of bot.py behavior:
//   /start [ref_XXXX] :
//     1. sync the NEW user's profile  (== bot_sync_profile)
//     2. credit the INVITER +20 CFT   (== bot_record_referral, deduped)
//     3. send the welcome message with a "Play" button carrying the ref
//     4. send the inviter a congratulatory alert
//   callback "how_to_play" : help popup
//
// The NEW user's own welcome bonus is handled separately by the game client's
// `record_referral` action (when they open the game), so this webhook must NOT
// credit the new user - matching bot.py exactly.
//
// One-time setup (PowerShell, see message):
//   setWebhook  -> https://jcbpgjtaoavqzwiixaha.supabase.co/functions/v1/bot-webhook
//   (secret_token from WEBHOOK_SECRET env var in Supabase Secrets) + setChatMenuButton
// ============================================================================

const WEBAPP_URL = Deno.env.get("WEBAPP_URL") || "https://crazyfarm.space/";
const CHANNEL_URL = Deno.env.get("CHANNEL_URL") || "https://t.me/crazyfarmgamey";
const WEBHOOK_SECRET = Deno.env.get("WEBHOOK_SECRET");
if (!WEBHOOK_SECRET) {
  console.error("[CRITICAL] WEBHOOK_SECRET environment variable is missing!");
}
const REFERRAL_REWARD_CFT = 20;

type TgFrom = {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
};

function isArabicUser(lang?: string): boolean {
  return !!lang && String(lang).toLowerCase().startsWith("ar");
}

async function tg(method: string, token: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await r.json()) as Record<string, unknown>;
  // Throw on Telegram API failure so the caller's catch marks the batch
  // as errored → 500 response → Telegram retries the update later.
  if (!r.ok || data.ok !== true) {
    throw new Error(`Telegram API error [${method}] status=${r.status}: ${String(data.description ?? "unknown")}`);
  }
  return data;
}

// ---------------- Welcome message (exact port of bot.py send_welcome_message)

function welcomePayload(chatId: number, first: string, lang?: string, refId?: number | null) {
  const ar = isArabicUser(lang);
  const appUrl = refId ? `${WEBAPP_URL}?tgWebAppStartParam=ref_${refId}` : WEBAPP_URL;

  const text = ar
    ? (
        `👋 <b>أهلاً بك يا ${first} في عالم مزرعة Crazy Farm!</b> 🌾\n\n` +
        "🎮 <b>أقوى لعبة Web3 زراعية وقتالية على شبكة TON!</b>\n\n" +
        "🌟 <b>مميزات اللعبة:</b>\n" +
        "• 🐝 <b>مزرعة النحل:</b> تعدين مجاني فوري لنقاط FARM وتطوير مستواك.\n" +
        "• 🐶 <b>سباق الجري RUN 3D:</b> تفادي العوائق واكسب مكافآت ونقاط فورية!\n" +
        "• ⚔️ <b>حلبة قتال الحيوانات PVP:</b> معارك تكتيكية (3v3 و 5v5 و 7v7) وجوائز كبرى.\n" +
        "• 🚀 <b>معززات الإعلانات اليومية:</b> أكمل 3 إعلانات واكسب +10,000 نقطة وعملات CFT يومياً!\n" +
        "• 💎 <b>إيردروب TON:</b> اربط محفظتك لتأكيد حصتك من عملات CFT في حدث التوزيع (TGE).\n\n" +
        `📢 <b>قناتنا الرسمية:</b> انضم لمتابعة التحديثات والجوائز:\n👉 ${CHANNEL_URL}\n\n` +
        "👇 <b>اضغط على الزر أدناه لبدء اللعب الآن مباشرة:</b>"
      )
    : (
        `👋 <b>Welcome ${first} to Crazy Farm!</b> 🌾\n\n` +
        "🎮 <b>The premier Web3 farming & tactical battle game on TON!</b>\n\n" +
        "🌟 <b>Game Features:</b>\n" +
        "• 🐝 <b>Bee Farm:</b> Free automatic mining of Farm Points & hive upgrades.\n" +
        "• 🐶 <b>3D RUN Sprint:</b> Dodge obstacles, collect rewards & sprint to victory!\n" +
        "• ⚔️ <b>PVP Animal Arena:</b> Tactical squad battles (3v3, 5v5, 7v7) with big prizes.\n" +
        "• 🚀 <b>Daily Mega Boosters:</b> Complete 3-ad chains to claim +10,000 Pts & CFT coins daily!\n" +
        "• 💎 <b>TON Airdrop:</b> Connect your TON wallet to secure your share of CFT tokens at TGE.\n\n" +
        `📢 <b>Official Channel:</b> Join for announcements and airdrop updates:\n👉 ${CHANNEL_URL}\n\n` +
        "👇 <b>Tap the button below to start playing:</b>"
      );

  const inviteText = ar
    ? "انضم معي في مزرعة Crazy Farm! اربح 20 عملة CFT فوراً واستعد للإيردروب على شبكة TON! 🌾🪙"
    : "Join me in Crazy Farm! Earn 20 CFT tokens instantly & prepare for the TON airdrop! 🌾🪙";

  return {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: "🎮 " + (ar ? "العب الآن | Crazy Farm" : "Play Crazy Farm"), web_app: { url: appUrl } }],
        [{ text: ar ? "📢 انضم للقناة الرسمية 🌾" : "📢 Official Channel 🌾", url: CHANNEL_URL }],
        [
          { text: ar ? "👥 دعوة الأصدقاء" : "👥 Invite Friends", switch_inline_query: inviteText },
          { text: ar ? "❓ كيفية اللعب والربح" : "❓ How to Play & Rewards", callback_data: "how_to_play" },
        ],
      ],
    },
  };
}

function howToPlayText(lang?: string): string {
  return isArabicUser(lang)
    ? "🌾 كيفية اللعب ونظام المكافآت:\n\n" +
      "1. اجمع نقاطاً مجانية من مزرعة النحل وطور مستواك وحيواناتك.\n" +
      "2. العب سباق الجري 3D Runner وتفادى الحواجز واكسب مكافآت فورية.\n" +
      "3. نافس في معارك الحيوانات (3v3 و 5v5 و 7v7) لحصد مئات النقاط.\n" +
      "4. استخدم معززات الإعلانات اليومية لكسب +10,000 نقطة وعملات CFT مجاناً.\n" +
      "5. اربط محفظتك TON لتسجيل حصتك في توزيع الإيردروب الرسمي (TGE)!"
    : "🌾 How to Play & Reward System:\n\n" +
      "1. Collect free points from your Bee Farm and upgrade your animals.\n" +
      "2. Play the 3D Dog RUN Sprint, dodge obstacles and sprint to win.\n" +
      "3. Compete in tactical PVP arena battles (3v3, 5v5, 7v7) to win massive points.\n" +
      "4. Complete Daily Mega Boosters to claim +10,000 Points & CFT coins daily.\n" +
      "5. Connect your TON wallet to register your on-chain share for TGE distribution!";
}

// ---------------- Inviter credit (exact port of bot_record_referral) --------
// Credits ONLY the inviter +20 CFT. The new user's own welcome bonus is a
// separate client-side action (game `record_referral`), so we do not touch it.

async function creditInviter(
  admin: ReturnType<typeof createClient>,
  inviterId: number,
  newUserId: number,
): Promise<{ credited: boolean; invCft?: number; friends?: number; reason?: string }> {
  if (!Number.isInteger(inviterId) || !Number.isInteger(newUserId) ||
      inviterId < 10000 || newUserId < 10000 || inviterId === newUserId) {
    return { credited: false, reason: "invalid_ids" };
  }

  // 1) Fetch both inviter and new user (matching crazy-farm-api record_referral rules)
  const [{ data: me, error: meErr }, { data: inviter, error: inviterErr }] = await Promise.all([
    admin.from("players").select("user_level, farms_data, hfc_balance").eq("telegram_id", newUserId).maybeSingle(),
    admin.from("players").select("user_level, farms_data, hfc_balance").eq("telegram_id", inviterId).maybeSingle(),
  ]);

  if (meErr) {
    console.error("[creditInviter] Error fetching new user:", meErr.message);
    return { credited: false, reason: "db_error" };
  }
  if (inviterErr) {
    console.error("[creditInviter] Error fetching inviter:", inviterErr.message);
    return { credited: false, reason: "db_error" };
  }

  // Rule A: Inviter must be a registered player in the game
  if (!inviter) {
    return { credited: false, reason: "inviter_not_found" };
  }

  // Rule B: New user must not be an already-progressed account (level > 2)
  if (me && Number(me.user_level || 1) > 2) {
    return { credited: false, reason: "progressed_account" };
  }

  const myFarms = me && typeof me.farms_data === "object" && me.farms_data !== null ? { ...(me.farms_data as Record<string, unknown>) } : {};
  if (myFarms.referred_by) {
    return { credited: false, reason: "already_referred" };
  }

  const invFarms = inviter && typeof inviter.farms_data === "object" && inviter.farms_data !== null
    ? { ...(inviter.farms_data as Record<string, unknown>) }
    : {};
  const referred = Array.isArray(invFarms.referred_users) ? [...(invFarms.referred_users as unknown[])] : [];

  if (referred.includes(newUserId) || referred.includes(String(newUserId))) {
    return { credited: false, reason: "already_referred", friends: Number(invFarms.invited_friends_count || referred.length) };
  }

  referred.push(newUserId);
  invFarms.referred_users = referred;
  invFarms.invited_friends_count = Math.max(Number(invFarms.invited_friends_count || 0), referred.length);
  const curCft = Number(invFarms.cft_balance !== undefined ? invFarms.cft_balance : (inviter.hfc_balance || 0));
  const newCft = curCft + REFERRAL_REWARD_CFT;
  invFarms.cft_balance = newCft;

  const { error } = await admin
    .from("players")
    .update({ hfc_balance: Math.floor(newCft), farms_data: invFarms })
    .eq("telegram_id", inviterId);
  if (error) {
    console.error("[creditInviter] Error updating inviter:", error.message);
    return { credited: false, reason: "db_error" };
  }

  return { credited: true, invCft: newCft, friends: Number(invFarms.invited_friends_count || referred.length) };
}

// ---------------- /start handler -------------------------------------------
async function handleStart(
  admin: ReturnType<typeof createClient>,
  token: string,
  msg: { chat: { id: number }; from: TgFrom; text: string },
): Promise<void> {
  const user = msg.from;
  const chatId = msg.chat.id;
  const first = user.first_name || "Farmer";
  const myId = user.id;

  const parts = String(msg.text || "").split(/\s+/);
  let refId: number | null = null;
  if (parts.length > 1) {
    const clean = parts[1].trim().replace("ref_", "").trim();
    if (/^\d+$/.test(clean)) refId = parseInt(clean, 10);
  }
  // Validate referral ID if present
  if (refId !== null && refId < 10000) {
    console.error(`[handleStart] Invalid referral ID: ${refId} (must be >= 10000)`);
    return; // Reject invalid referral
  }

  // 1) Sync the new user's profile (== bot_sync_profile)
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || user.username || "Farmer";
  if (myId >= 10000) {
    // Use explicit update/insert instead of upsert to avoid PostgREST 400 errors
    const { data: existing, error: fetchErr } = await admin
      .from("players")
      .select("telegram_id")
      .eq("telegram_id", myId)
      .maybeSingle();

    if (fetchErr) {
      console.error("[handleStart] DB fetch error:", fetchErr.message);
      throw new Error(`DB fetch error: ${fetchErr.message}`);
    }

    if (existing) {
      const { error: updErr } = await admin
        .from("players")
        .update({ username: user.username || fullName, full_name: fullName, last_active: new Date().toISOString() })
        .eq("telegram_id", myId);
      if (updErr) throw new Error(`DB update error: ${updErr.message}`);
    } else {
      const { error: insErr } = await admin
        .from("players")
        .insert({
          telegram_id: myId,
          username: user.username || fullName,
          full_name: fullName,
          points: 0,
          hfc_balance: 0,
          user_level: 1,
          is_vip: false,
          farms_data: {},
          last_active: new Date().toISOString(),
        });
      if (insErr) throw new Error(`DB insert error: ${insErr.message}`);
    }
  }

  // 2) Credit the inviter (== bot_record_referral) + instant alert
  let refMsg: string | null = null;
  if (refId && refId !== myId) {
    const res = await creditInviter(admin, refId, myId);
    if (res.reason === "db_error") {
      // DB failure — throw so the webhook returns 500 and Telegram retries
      throw new Error("[creditInviter] db_error: referral credit could not be persisted");
    }
    if (res.credited) {
      const ar = isArabicUser(user.language_code);
      refMsg = ar
        ? `\n\n🎉 <b>تم ترحيب الصديق! +${REFERRAL_REWARD_CFT} CFT أُودِعت في محفظة الداعي.</b>`
        : `\n\n🎉 <b>Friend joined! +${REFERRAL_REWARD_CFT} CFT credited to the inviter's wallet.</b>`;

      await tg("sendMessage", token, {
        chat_id: refId,
        text:
          "🎉 <b>مبروك! انضم صديق جديد عبر رابط الدعوة الخاص بك!</b> 🌾\n\n" +
          `🪙 <b>تم إيداع +${REFERRAL_REWARD_CFT} عملة CFT فوراً في محفظتك وحسابك!</b>\n` +
          `👥 إجمالي أصدقائك: <b>${res.friends}</b>\n\n` +
          "👇 اضغط على الزر أدناه لتفقد رصيدك في اللعبة:",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "🎮 فتح اللعبة | Crazy Farm", web_app: { url: WEBAPP_URL } }]],
        },
      });
    }
  }

  // 3) Welcome message
  const payload = welcomePayload(chatId, first, user.language_code, refId);
  if (refMsg) payload.text += refMsg;
  await tg("sendMessage", token, payload);
}

// ---------------- Server ----------------------------------------------------

Deno.serve(async (req: Request) => {
  // Telegram performs a GET when (re-)setting the webhook URL
  if (req.method === "GET") {
    return new Response("ok", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const token = Deno.env.get("TELEGRAM_BOT_TOKEN") || "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!token || !supabaseUrl || !serviceKey) {
    return new Response("Server configuration incomplete", { status: 500 });
  }

  // Telegram delivers our configured secret_token as the request header
  // "X-Telegram-Bot-Api-Secret-Token" (NOT in the JSON body). Reject any
  // request that does not carry the exact header, so only genuine Telegram
  // webhooks get processed.
  const providedSecret = req.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (!WEBHOOK_SECRET || providedSecret !== WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }

  let updates: Array<Record<string, unknown>>;
  try {
    const json = await req.json();
    updates = Array.isArray(json) ? json : [json];
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Cross-request idempotency: claim each update_id in the DB so a Telegram
  // retry (re-delivery of the same batch) does not re-process / re-credit.
  // Within a batch we also de-dupe locally to skip repeats in one payload.
  const processedUpdateIds = new Set<number>();
  let hasError = false;

  for (const update of updates) {
    const updateId = (update as { update_id?: number }).update_id;
    if (updateId !== undefined && processedUpdateIds.has(updateId)) continue;
    if (updateId !== undefined) processedUpdateIds.add(updateId);

    const msg = (update.message || null) as { chat: { id: number }; from: TgFrom; text?: string } | null;
    const cb = (update.callback_query || null) as { id: string; data?: string; from?: TgFrom } | null;

    // Atomically claim this update so concurrent/retired deliveries skip it.
    let claimed = false;
    if (updateId !== undefined) {
      const { data: claimRows, error: claimErr } = await admin
        .from("bot_processed_updates")
        .insert({ update_id: updateId })
        .select("update_id");
      if (claimErr) {
        console.error("idempotency claim error:", claimErr.message);
        // A unique violation means another delivery already claimed this update.
        if (claimErr.code === "23505") {
          continue;
        }
        // Missing table, privileges, or database outages must not silently
        // process the update again.
        hasError = true;
        continue;
      } else if (claimRows && claimRows.length > 0) {
        claimed = true; // we are the owner of this update_id
      } else {
        console.error("idempotency claim unexpectedly returned no rows");
        hasError = true;
        continue;
      }
    }

    try {
      if (msg && msg.text && msg.text.startsWith("/start")) {
        await handleStart(admin, token, msg);
      }
      if (cb && cb.data === "how_to_play") {
        await tg("answerCallbackQuery", token, {
          callback_query_id: cb.id,
          text: howToPlayText(cb.from?.language_code),
          show_alert: true,
        });
      }
      // Success: keep the claim so future retries skip this update.
    } catch (e) {
      // Failure: release the claim so a later retry can re-process it,
      // then surface 500 to make Telegram retry the whole batch.
      if (claimed && updateId !== undefined) {
        const { error: relErr } = await admin
          .from("bot_processed_updates")
          .delete()
          .eq("update_id", updateId);
        if (relErr) console.error("idempotency release error:", relErr.message);
      }
      console.error("bot-webhook update error:", e);
      hasError = true;
    }
  }

  if (hasError) {
    return new Response("Internal Server Error", { status: 500, headers: { "Content-Type": "text/plain" } });
  }

  return new Response("ok", { status: 200, headers: { "Content-Type": "text/plain" } });
});
