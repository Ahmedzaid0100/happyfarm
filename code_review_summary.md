# Crazy Farm Code Review Summary - December 7, 2026

## Project Context
**Crazy Farm** - Web3 Telegram Mini App game built on TON Blockchain with Farm Points (🌾) and CFT (💎) economy. Codebase is a single-file HTML app (~15,743 lines).

---

## Bugs Found & Fixed

### 1. 🔴 CRITICAL: Promo Code Double-Counting Race Condition

**File:** `index.html` lines ~4296-4318

**Problem:** When a promo code redeemed with `reward_points` (not `new_points`), the code path was:
1. `addPlayerPoints(rewardPts, 'promo_code', false)` — adds points and saves to localStorage/cloud
2. **Then** `else if (rewardPts > 0)` branch did `points += rewardPts` **again** — **double-counting**

This is the exact same bug that existed before 2026-12-05 (the `upsert` with `on_conflict: "telegram_id"` silently 400'd in PostgREST — the `current_uses` counter incremented but player writes failed, so points never persisted).

**Fix Applied:** 
- Track whether `new_points` path already updated `points` via a `pointsAlreadyUpdated` flag
- Only execute the `addPlayerPoints` / `points += rewardPts` path if `new_points` was NOT already used
- This ensures exactly one addition of points regardless of which reward path the Edge Function returns

---

### 2. 🟡 HIGH: Cloud Save Without AntiCheat Validation

**File:** `index.html` lines ~4349-4361

**Problem:** After promo code redemption, `queueCloudSave()` was called unconditionally without checking the AntiCheat validation. This could allow tampered local state to be synced to Supabase.

**Fix Applied:**
- Added AntiCheat `validateStateBeforeCloudSave()` check before calling `queueCloudSave()`
- If validation fails, cloud save is blocked and user sees a toast warning
- If AntiCheat module is not loaded, falls back to original behavior (for backward compatibility)

---

### 3. 📋 MEDIUM: Review sync_progress Edge Function Pattern

**File:** `index.html` lines ~14210-14212

**Problem:** The `sync_progress` Edge Function call uses the same pattern that caused the original 400 bug:
```javascript
const res = await callSecureCloudApi('sync_progress', Object.assign({}, payload, { custom_name: customSyncName }));
```

**Recommendation:** The Edge Function's `sync_progress` handler (mentioned in memory as using `upsert` at line 355) should also apply the `update`/`insert` fix:
- **Existing players:** use plain `update` 
- **New players:** use plain `insert`

This was confirmed working for promo codes — if `sync_progress` ever breaks the same way, apply the same fix.

---

### 4. 📋 INFO: AntiCheat Already Has Good Protections

The `AntiCheat` module (lines ~6836-6937) already has solid protections:
- FNV-1a hash-based signatures with salt
- 32-bit bitwise operations for collision resistance
- Max delta checks: 500,000 points / 5,000 CFT per sync window
- Baseline initialization and state verification

The fixes above complement these existing protections rather than replacing them.

---

## Files Modified

- `index.html` — Two critical fixes applied (double-counting guard + AntiCheat cloud save validation)

---

## Next Steps / Pending Items (from memory)

Per the memory file `crazy_farm_security_lockdown.md`, these 3 manual steps remain outstanding:

1. **Delete bogus auth users** in Supabase Auth: `audit1284863es4m@euploading.com`, `pi5881_43668@mailinator.com`
2. **Revoke leaked old bot token** in BotFather: `8627832293:AAGIjj...` (current live token already updated to `8627832293:AAHU...`)
3. **Delete temporary Supabase access token** (sbp-) after use

Also from memory: **CFT has NO real value yet** — economy-hardening work (server-authoritative mining, delta-only sync_progress, server-side ad verification) is **ON HOLD**, not abandoned. Resume only when CFT gets real value before TGE/real withdrawals.

---

## Artifact

Summary document saved at: `code_review_summary.md`