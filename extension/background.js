// Zhuoton background service worker (MV3).
// Owns the pomodoro clock and the site shield so both survive tab changes.
// Load the shared types & defaults module. The JSDoc typedefs in there
// are the canonical shapes for everything that crosses the
// chrome.storage.local boundary — the webapp's src/lib/shared-types.ts
// is a hand-mirror kept in sync. Adding or renaming a shared field
// should touch both files in the same commit.
importScripts("lib/shared-types.js");
importScripts("config.js");
const {
  SHIELD_DEFAULTS,
  TIMER_FIELDS,
  APP_STATE_KEY_FOR, // per-identity appState key (mirror of app-store.ts)
} = globalThis.ZHUOTON_SHARED;
// Defaults the extension seeds for the FULL timerState (timer-only
// fields) on first install. SHIELD_DEFAULTS from the shared module
// covers the shared shield fields — those merge in via the spread
// below. Both halves are pulled from the shared module so adding a
// new timer field or a new shield field is a one-file change.
const { TIMER_DEFAULTS: TIMER_DEFAULTS_VALUES } = globalThis.ZHUOTON_SHARED;
const DEFAULTS = {
  ...Object.fromEntries(
    TIMER_FIELDS.map((k) => [k, TIMER_DEFAULTS_VALUES[k]]),
  ),
  ...SHIELD_DEFAULTS,
};
// ── Active identity tracking ───────────────────────────────────────────────
//
// The background is stateless across service-worker restarts, so the
// "who is currently signed in" answer has to be reconstructed each
// time. The webapp's FocusProvider pings us via the content-script
// bridge with `{ type: "AUTH_CHANGED", mode, userId }` whenever the
// page's identity changes, and we keep the last value in module
// memory. We persist the LAST KNOWN active identity to chrome.storage
// too (under a dedicated key), so a service-worker restart before the
// next AUTH_CHANGED ping doesn't accidentally surface the previous
// user's data.
//
// Default at startup is the guest identity — no signed-in user, no
// stored data. The webapp will re-assert the real identity as soon as
// its React tree mounts and getCurrentUser resolves.
const ACTIVE_AUTH_KEY = "activeAuth";
const GUEST_IDENTITY = Object.freeze({ mode: "guest", userId: null });
let activeIdentity = GUEST_IDENTITY;
// A promise that resolves once the persisted identity has been loaded from
// storage. Any path that needs the correct identity BEFORE the webapp tab
// has sent AUTH_CHANGED (onStartup, onAlarm after SW restart) must await
// this before calling getState() / syncShield().
const identityReady = chrome.storage.local.get(ACTIVE_AUTH_KEY).then((got) => {
  if (got && got[ACTIVE_AUTH_KEY]) {
    activeIdentity = got[ACTIVE_AUTH_KEY];
  }
}).catch(() => { /* storage unavailable — stay as guest */ });
function setActiveIdentity(next) {
  activeIdentity = next;
  try {
    chrome.storage.local.set({ [ACTIVE_AUTH_KEY]: next });
  } catch {
    // Best-effort persistence. Memory is the source of truth.
  }
}
// Compute the namespaced appState key for the current identity.
// Mirrors appStateKeyFor() in src/lib/app-store.ts. If the shared
// module didn't ship a helper, fall back to the inline implementation
// — keeps the extension build independent of a one-line bug in the
// shared module.
function currentAppStateKey() {
  if (typeof APP_STATE_KEY_FOR === "function") {
    return APP_STATE_KEY_FOR(activeIdentity);
  }
  if (activeIdentity.mode === "signed-in" && activeIdentity.userId) {
    return `appState:user:${activeIdentity.userId}`;
  }
  if (activeIdentity.mode === "guest") {
    return "appState:guest";
  }
  return "appState:anon";
}
// ── State read/write (per-identity) ─────────────────────────────────────────
//
// Timer fields stay in their own key (chrome.storage.local["timerState"]).
// Everything else goes to the current identity's appState slot. The
// TIMER_FIELDS list (from the shared module) is the membership test.
//
// The legacy unscoped `appState` key is still READ on first install so
// we can migrate it into the new per-identity slot (see the migration
// shim below). After migration it is deleted. This preserves the
// single-blob user data that existed before the per-identity fix.
async function getState() {
  const appKey = currentAppStateKey();
  const got = await chrome.storage.local.get(["timerState", appKey]);
  // If the per-identity slot is empty but the legacy blob exists, do
  // a one-shot migration. This runs only on the first read for a given
  // identity; once we copy + delete the legacy key, subsequent reads
  // hit the new slot.
  let appStatePortion = got[appKey] ?? {};
  if (
    Object.keys(appStatePortion).length === 0 &&
    activeIdentity.mode !== "anonymous"
  ) {
    const legacy = await chrome.storage.local.get("appState");
    if (legacy && legacy.appState) {
      appStatePortion = legacy.appState;
      await chrome.storage.local.set({ [appKey]: appStatePortion });
      await chrome.storage.local.remove("appState");
    }
  }
  return {
    ...DEFAULTS,
    ...(got.timerState ?? {}),
    ...appStatePortion,
  };
}
async function setState(patch) {
  const current = await getState();
  const next = { ...current, ...patch };
  // Timer-specific fields go to timerState (shared with web app);
  // everything else goes to the current identity's appState slot. The
  // membership test is the SHARED module's TIMER_FIELDS list — adding
  // a new timer field to the shared module is now enough; no edit to
  // background.js.
  const timerState = {};
  const appState = {};
  for (const [k, v] of Object.entries(next)) {
    if (TIMER_FIELDS.includes(k)) timerState[k] = v;
    else appState[k] = v;
  }
  const appKey = currentAppStateKey();
  if (activeIdentity.mode !== "anonymous") {
    await chrome.storage.local.set({ timerState, [appKey]: appState });
  }
  await syncShield(next, "state-write");
  await broadcastState(next);
  return next;
}
function minutesFor(state, mode) {
  // The per-mode minutes are in appState.settings (per-user), not in
  // timerState (device-shared). Reading them from the right place is
  // what stops the "settings say 25, timer says 45" mismatch.
  const settings = state.settings || {};
  if (mode === "focus") return settings.focusMinutes ?? 25;
  if (mode === "short") return settings.shortMinutes ?? 5;
  return settings.longMinutes ?? 20;
}
async function broadcastState(state) {
  try {
    const extId = chrome.runtime.id;
    // APP_ORIGIN comes from config.js. Fall back to prod if the import
    // ever fails (shouldn't, but defensive beats broken broadcasts).
    const origin =
      (typeof APP_ORIGIN !== "undefined" && APP_ORIGIN) ||
      "https://zhuoton.app";
    // Stamp the broadcast with the active identity so the receiving
    // page can drop it if it has since re-keyed to a different user.
    const targets = await chrome.tabs.query({
      url: [
        `${origin}/*`,
        // Keep zhuoton.app reachable so the dev build still pushes
        // state to the production app if a user happens to have it open.
        "https://zhuoton.app/*",
      ],
    });
    for (const tab of targets) {
      if (!tab.id) continue;
      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: "STATE_CHANGED",
          state,
          source: "zhuoton-extension",
          extId,
          // The page can use this to drop stale updates after an
          // identity transition (e.g. user A signs out and user B
          // signs in before the page re-keys).
          identity: { ...activeIdentity },
        });
      } catch {
        // tab has no listener (different webapp surface) — ignore
      }
    }
  } catch {
    // tabs API not available (e.g. service worker startup race) — ignore
  }
}
const SHIELD_RULE_ID_START = 10_000;
const SOFT_BYPASS_RULE_ID_START = 30_000;
const SOFT_BYPASS_MS = 60_000;
// updateDynamicRules is asynchronous. Several legitimate events can request
// a sync together (page snapshot, storage change, timer change); serialize
// them so a later call never builds rules from a stale pre-update rule list.
let shieldSyncQueue = Promise.resolve();

function normalizeBlockedHost(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  try {
    // URL.hostname gives us the lower-cased, port-free ASCII hostname that
    // declarativeNetRequest expects in requestDomains.
    return new URL(raw.includes("://") ? raw : `https://${raw}`).hostname || null;
  } catch {
    return null;
  }
}

function syncShield(state, reason = "unspecified") {
  const work = shieldSyncQueue
    .catch(() => {})
    .then(() => syncShieldNow(state, reason));
  shieldSyncQueue = work;
  return work;
}

async function syncShieldNow(state, reason) {
  const blockDuringFocusOnly =
    state.settings?.blockDuringFocusOnly ?? state.blockDuringFocusOnly ?? false;
  const shouldBlock = blockDuringFocusOnly
    ? state.running && state.mode === "focus"
    : true;

  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  // Dynamic rules belong to the whole extension. Keep shield rules in their
  // own range so sync never deletes another future DNR feature's rules.
  const shieldPageUrl = chrome.runtime.getURL("blocked.html");
  const removeRuleIds = existing
    .filter((rule) => {
      if (rule.id >= SHIELD_RULE_ID_START) return true;
      // One-time migration: older releases used IDs 1..n. Only remove an
      // old rule when it demonstrably redirects to this extension's shield
      // page, leaving unrelated dynamic rules alone.
      const redirect = rule.action?.redirect;
      return (
        redirect?.extensionPath?.startsWith("/blocked.html") ||
        redirect?.url?.startsWith(shieldPageUrl)
      );
    })
    .map((rule) => rule.id);

  const candidates = (state.blocked || [])
    .filter((site) => site && site.enabled !== false)
    .map((site) => ({ ...site, host: normalizeBlockedHost(site.host) }))
    .filter((site) => site.host);

  const addRules = shouldBlock
    ? candidates.map((site, index) => {
          return {
            id: SHIELD_RULE_ID_START + index,
            priority: 1,
            action: {
              type: "redirect",
              // Chrome's canonical redirect-to-extension-page form. The
              // blocked page fetches the matched rule's site/mode separately.
              redirect: { extensionPath: "/blocked.html" },
            },
            condition: {
              // Matches exact domain AND all subdomains automatically
              requestDomains: [site.host],
              resourceTypes: ["main_frame"],
            },
          };
        })
    : [];

  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds,
      addRules,
    });
    console.info("[zhuoton/shield] rules synced", {
      reason,
      blockDuringFocusOnly,
      timer: { running: Boolean(state.running), mode: state.mode },
      requestedSites: Array.isArray(state.blocked) ? state.blocked.length : 0,
      installedRules: addRules.map((rule) => rule.condition.requestDomains[0]),
    });
  } catch (err) {
    console.error("[zhuoton/shield] rule sync failed", {
      reason,
      blockDuringFocusOnly,
      shouldBlock,
      candidates,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// Available for unpacked extensions when declarativeNetRequestFeedback is
// enabled. This proves that Chrome matched the navigation to a shield rule,
// separating a matching failure from a blocked-page rendering issue.
chrome.declarativeNetRequest.onRuleMatchedDebug?.addListener((match) => {
  if (match.rule.ruleId < SHIELD_RULE_ID_START) return;
  console.info("[zhuoton/shield] navigation matched shield rule", {
    ruleId: match.rule.ruleId,
    tabId: match.request.tabId,
    url: match.request.url,
  });
});
async function startTimer(mode) {
  const state = await getState();
  const m = mode || state.mode;
  const mins = minutesFor(state, m);
  // If we have a paused remaining, resume from there; otherwise start fresh
  const durationMs = state.pausedRemaining ?? (mins * 60_000);
  const endsAt = Date.now() + durationMs;
  chrome.alarms.create("zhuoton-interval", { when: endsAt });
  return setState({ mode: m, running: true, endsAt, pausedRemaining: null });
}
async function stopTimer() {
  chrome.alarms.clear("zhuoton-interval");
  const state = await getState();
  // Store how much was left so resuming works correctly
  const pausedRemaining = state.endsAt ? Math.max(0, state.endsAt - Date.now()) : null;
  return setState({ running: false, endsAt: null, pausedRemaining });
}

async function grantSoftBypass(tabId, requestedHost) {
  const host = normalizeBlockedHost(requestedHost);
  if (!host) throw new Error("Invalid blocked host for soft bypass.");
  const ruleId = SOFT_BYPASS_RULE_ID_START + tabId;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [{
      id: ruleId,
      priority: 10,
      action: { type: "allow" },
      condition: {
        tabIds: [tabId],
        requestDomains: [host],
        resourceTypes: ["main_frame"],
      },
    }],
  });
  chrome.alarms.create(`zhuoton-soft-bypass:${tabId}`, {
    when: Date.now() + SOFT_BYPASS_MS,
  });
  await chrome.tabs.update(tabId, { url: `https://${host}` });
  console.info("[zhuoton/shield] granted temporary soft bypass", { tabId, host });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  // Always await identity before reading state — the service worker may
  // have been terminated and just restarted; activeIdentity would be
  // GUEST_IDENTITY until storage resolves.
  await identityReady;
  if (alarm.name === "zhuoton-calendar-sync") {
    await syncCalendarInBackground();
    return;
  }
  if (alarm.name.startsWith("zhuoton-soft-bypass:")) {
    const tabId = Number(alarm.name.slice("zhuoton-soft-bypass:".length));
    if (Number.isInteger(tabId)) {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [SOFT_BYPASS_RULE_ID_START + tabId],
      });
      console.info("[zhuoton/shield] soft bypass expired", { tabId });
    }
    return;
  }
  if (alarm.name !== "zhuoton-interval") {
    // Unknown alarm — still re-sync the shield in case rules were lost
    // when the service worker terminated.
    const state = await getState();
    await syncShield(state, "unknown-alarm");
    return;
  }
  const state = await getState();
  const settings = state.settings || {};
  if (state.mode === "focus") {
    const key = new Date().toISOString().slice(0, 10);
    const history = { ...state.history };
    history[key] = (history[key] || 0) + (settings.focusMinutes ?? 25);
    const completedRounds = state.completedRounds + 1;
    const next = completedRounds % (settings.roundsBeforeLong ?? 4) === 0 ? "long" : "short";
    await setState({ history, completedRounds, mode: next, running: false, endsAt: null });
  } else {
    await setState({ mode: "focus", running: false, endsAt: null });
  }
  chrome.notifications?.create?.({
    type: "basic",
    iconUrl: "icon.png",
    title: "Zhuoton",
    message: "Interval finished.",
  });
});
// OAuth relay — the only place in the extension that has access to
// chrome.identity. The webapp page can't call it directly (not in the
// extension's origin, not in the content-script API surface), so the
// content script (webapp-bridge.js) forwards these messages here and we
// perform the actual getAuthToken / removeCachedAuthToken calls.
//
// `interactive: true` is what pops the Google consent screen. We keep
// the channel open (return true below) so the async identity callback
// can call sendResponse once Google finishes — otherwise the page-side
// promise would never resolve.
function handleConnectGoogle(sendResponse) {
  try {
    chrome.identity.getAuthToken({ interactive: true }, (token) => {
      if (chrome.runtime.lastError || !token) {
        sendResponse({
          ok: false,
          error: chrome.runtime.lastError?.message ?? "No token returned.",
        });
        return;
      }
      sendResponse({ ok: true, token });
    });
  } catch (e) {
    // Defensive: some Chrome versions throw synchronously if the
    // oauth2 client_id is misconfigured (e.g. created as "Web
    // application" instead of "Chrome extension"). Surface that as
    // a clean error rather than a service-worker crash.
    sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}
function handleGetSilentToken(sendResponse) {
  chrome.identity.getAuthToken({ interactive: false }, (token) => {
    if (chrome.runtime.lastError || !token) {
      sendResponse({ ok: false });
      return;
    }
    sendResponse({ ok: true, token });
  });
}
function handleDisconnectGoogle(token, sendResponse) {
  if (!token) {
    sendResponse({ ok: true });
    return;
  }
  chrome.identity.removeCachedAuthToken({ token }, () => {
    // Best-effort revoke with Google. We don't block on this — the goal
    // is "the extension forgets the token", which is already done by
    // removeCachedAuthToken. If the revoke call fails (offline, etc.),
    // the cached grant will still expire on its own server-side.
    fetch(
      `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`,
      { method: "POST" },
    ).catch(() => {});
    sendResponse({ ok: true });
  });
}
// Clears EVERY cached OAuth token Chrome is holding for this extension
// (not just one token value). Unlike handleDisconnectGoogle, this does
// NOT call Google's /revoke endpoint — the grant stays alive server-side,
// only Chrome's local identity cache is wiped. This is what we want on
// a plain app sign-out: the next interactive getAuthToken() call is
// forced to do a genuine fresh request instead of Chrome silently trying
// to reuse cached grant state that's now out of sync with the app's own
// session — that mismatch is what was producing Google's 403 "you do
// not have access to this page" on re-sign-in.
function handleClearIdentityCache(sendResponse) {
  try {
    chrome.identity.clearAllCachedAuthTokens(() => {
      sendResponse({ ok: true });
    });
  } catch (e) {
    sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

// Update the active identity from a page-side AUTH_CHANGED ping.
// Idempotent — re-pinging the same identity is a no-op.
async function handleAuthChanged(payload) {
  const next = normalizeIdentity(payload);
  const same =
    next.mode === activeIdentity.mode &&
    (next.userId || null) === (activeIdentity.userId || null);
  if (!same) {
    setActiveIdentity(next);
  }
  // Installation/startup can only know the last identity (or guest), so it
  // may briefly arm that identity's list. Re-sync immediately after the page
  // tells us who is actually using the app; do not wait for a later storage
  // write that may never happen in an already-hydrated account.
  const state = await getState();
  await syncShield(state, `identity-change:${currentAppStateKey()}`);
  console.info("[zhuoton/shield] identity applied", {
    identity: { ...activeIdentity },
    appStateKey: currentAppStateKey(),
    blockedHosts: (state.blocked || []).map((site) => site.host),
  });
  return { ok: true, identity: next };
}
function normalizeIdentity(payload) {
  if (!payload || typeof payload !== "object") return GUEST_IDENTITY;
  const mode = payload.mode;
  const userId = typeof payload.userId === "string" && payload.userId.length > 0
    ? payload.userId
    : null;
  if (mode === "signed-in" && userId) {
    return { mode: "signed-in", userId };
  }
  if (mode === "guest") {
    return { mode: "guest", userId: null };
  }
  // "checking" / "anonymous" / unknown — treat as anonymous so the
  // background doesn't surface a signed-in user's data before the
  // page confirms who it is.
  return { mode: "anonymous", userId: null };
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    // Always resolve identity first. On a fresh SW start (after termination)
    // activeIdentity is GUEST until storage resolves — any message that
    // arrives before that would read the wrong slot.
    await identityReady;
    if (msg.type === "GET_STATE") {
      const state = await getState();
      sendResponse({ state, identity: { ...activeIdentity } });
    }
    else if (msg.type === "START") sendResponse(await startTimer(msg.mode));
    else if (msg.type === "STOP") sendResponse(await stopTimer());
    else if (msg.type === "PATCH") sendResponse(await setState(msg.patch));
    else if (msg.type === "GET_EXTENSION_ID") sendResponse(chrome.runtime.id);
    else if (msg.type === "GET_IDENTITY") {
      sendResponse({ ok: true, identity: { ...activeIdentity } });
    }
    else if (msg.type === "AUTH_CHANGED") {
      sendResponse(await handleAuthChanged(msg));
    }
    else if (msg.type === "CONNECT_GOOGLE") {
      handleConnectGoogle(sendResponse);
      return; // async — keep channel open via the outer `return true`
    }
    else if (msg.type === "GET_SILENT_TOKEN") {
      handleGetSilentToken(sendResponse);
      return;
    }
    else if (msg.type === "DISCONNECT_GOOGLE") {
      handleDisconnectGoogle(msg.token, sendResponse);
      return;
    }
    else if (msg.type === "CLEAR_IDENTITY_CACHE") {
      handleClearIdentityCache(sendResponse);
      return;
    }
    else if (msg.type === "SYNC_SHIELD") {
      // The webapp runs outside the extension's isolated world, so its
      // visible state can be in page storage rather than chrome.storage.
      // Accept a small, explicit snapshot to make this account's visible
      // block list and timer authoritative for the shield.
      const snapshot = msg.shieldState;
      let state;
      if (snapshot && Array.isArray(snapshot.blocked) && snapshot.timer) {
        const current = await getState();
        state = await setState({
          blocked: snapshot.blocked,
          settings: {
            ...(current.settings || {}),
            blockDuringFocusOnly: Boolean(snapshot.blockDuringFocusOnly),
          },
          mode: snapshot.timer.mode,
          running: Boolean(snapshot.timer.running),
          endsAt: snapshot.timer.endsAt ?? null,
          pausedRemaining: snapshot.timer.pausedRemaining ?? null,
          completedRounds: Number.isFinite(snapshot.timer.completedRounds)
            ? snapshot.timer.completedRounds
            : 0,
        });
        console.info("[zhuoton/shield] received page shield snapshot", {
          appStateKey: currentAppStateKey(),
          blockedHosts: snapshot.blocked.map((site) => site?.host),
          timer: snapshot.timer,
        });
      } else {
        state = await getState();
        await syncShield(state, "explicit-sync");
      }
      sendResponse({ ok: true });
    }
    else if (msg.type === "GET_SHIELD_DEBUG") {
      const state = await getState();
      const rules = await chrome.declarativeNetRequest.getDynamicRules();
      sendResponse({
        state: {
          running: state.running,
          mode: state.mode,
          blockDuringFocusOnly:
            state.settings?.blockDuringFocusOnly ?? state.blockDuringFocusOnly ?? false,
          blocked: state.blocked || [],
        },
        rules: rules.filter((rule) => rule.id >= SHIELD_RULE_ID_START),
      });
    }
    else if (msg.type === "GET_BLOCKED_PAGE_CONTEXT") {
      const state = await getState();
      const candidates = (state.blocked || [])
        .filter((site) => site && site.enabled !== false)
        .map((site) => ({ ...site, host: normalizeBlockedHost(site.host) }))
        .filter((site) => site.host);
      let matchedRuleId = null;
      if (sender.tab?.id !== undefined) {
        try {
          const matches = await chrome.declarativeNetRequest.getMatchedRules({
            tabId: sender.tab.id,
          });
          matchedRuleId = [...matches.rulesMatchedInfo]
            .reverse()
            .find((match) => match.rule.ruleId >= SHIELD_RULE_ID_START)
            ?.rule.ruleId ?? null;
        } catch (error) {
          console.warn("[zhuoton/shield] could not read matched-rule context", error);
        }
      }
      const index = matchedRuleId === null ? 0 : matchedRuleId - SHIELD_RULE_ID_START;
      const site = candidates[index] || candidates[0] || null;
      sendResponse({
        host: site?.host ?? "This site",
        strict: Boolean(site?.strict),
        matchedRuleId,
      });
    }
    else if (msg.type === "OPEN_SOFT_BYPASS") {
      if (sender.tab?.id === undefined) {
        sendResponse({ ok: false, error: "No browser tab available for bypass." });
      } else {
        try {
          await grantSoftBypass(sender.tab.id, msg.host);
          sendResponse({ ok: true });
        } catch (error) {
          console.error("[zhuoton/shield] could not open soft bypass", error);
          sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    else if (msg.type === "GO_BACK_FROM_BLOCKED") {
      if (sender.tab?.id === undefined) {
        sendResponse({ ok: false });
      } else {
        try {
          await chrome.tabs.goBack(sender.tab.id);
          sendResponse({ ok: true });
        } catch {
          sendResponse({ ok: false });
        }
      }
    }
    else sendResponse(null);
  })();
  return true; // keep the message channel open for async sendResponse
});
// ── Shield re-sync on storage change ─────────────────────────────────────────
//
// The webapp writes blocked-site changes directly to chrome.storage.local
// via app-store.ts writeAppState — it does NOT go through the background's
// setState(), so syncShield() is never called from that path.
//
// This listener closes that gap: whenever the appState slot for the active
// identity changes we pull the latest state and re-sync the DNR rules.
// The identity key can change mid-session (sign-in / sign-out), so we check
// any key that matches the appState: prefix instead of caching it once.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  // Check if any changed key is an appState slot or the timerState
  const shieldKeys = Object.keys(changes).filter(
    (k) => k.startsWith("appState:") || k === "timerState",
  );
  if (shieldKeys.length === 0) return;
  // Await identity first so getState() reads the right storage slot,
  // then re-sync the DNR rules. We do NOT call setState() here to
  // avoid a write→onChanged→write loop.
  identityReady
    .then(() => getState())
    .then((state) => syncShield(state, `storage-change:${shieldKeys.join(",")}`))
    .catch((error) => console.error("[zhuoton/shield] storage-triggered sync failed", error));
});

// ── Startup shield arm ────────────────────────────────────────────────────────
//
// When Chrome launches (or the extension updates), the service worker starts
// fresh with no DNR rules. We must re-arm the shield from storage immediately
// so sites are blocked even before the webapp tab opens — or if it never opens.
//
// onStartup fires on Chrome launch (not on extension reload; onInstalled
// covers that). Both wait for identityReady so the correct per-user appState
// slot is read before calling syncShield.
chrome.runtime.onStartup.addListener(async () => {
  await identityReady;
  const state = await getState();
  await syncShield(state, "startup");
  // Restore the countdown alarm if the timer was running when Chrome closed.
  // Without this, a running focus session survives a restart in storage
  // (running=true, endsAt=<future ms>) but the alarm that would have fired
  // is gone, so the shield would stay armed forever with no way to end.
  if (state.running && state.endsAt) {
    const remaining = state.endsAt - Date.now();
    if (remaining > 0) {
      chrome.alarms.create("zhuoton-interval", { when: state.endsAt });
    } else {
      // The session ended while Chrome was closed — expire it now.
      await setState({ running: false, endsAt: null, pausedRemaining: null });
    }
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  await identityReady;
  // Arm the shield immediately on install/update — don't wait for the webapp tab.
  const existingState = await getState();
  await syncShield(existingState, "installed");
  await setState({});
  // PRD §8.2.3 (background sync) — keep the calendar event cache warm
  // even when no panel/popup is open. The alarm period is 2 minutes,
  // which is short enough that opening the panel after a few minutes
  // away usually shows the latest events from cache without a visible
  // fetch spinner. The fetch is silent (non-interactive) so a user
  // who's revoked the grant just gets `status: "expired"` reflected
  // in storage rather than a consent screen.
  chrome.alarms.create("zhuoton-calendar-sync", { periodInMinutes: 2 });
});
// Background calendar sync — runs from chrome.alarms so the workspace
// tab / popup doesn't have to be open for the cache to stay current.
// PRD §8.2.3 specifically calls out the "I added an event in Google
// Calendar, opened the panel, and it wasn't there yet" path as the
// number-one integration-stability complaint; this is the fix.
async function syncCalendarInBackground() {
  try {
    if (activeIdentity.mode !== "signed-in") return; // guest/anonymous — no calendar to sync
    const appKey = currentAppStateKey();
    const got = await chrome.storage.local.get(appKey);
    const appState = got[appKey];
    if (!appState?.integrations?.google?.connected) return;
    const google = appState.integrations.google;
    const selectedCalendars = google.selectedCalendars;
    if (!selectedCalendars || selectedCalendars.length === 0) return;
    // Silent token — never pops a consent screen. If it's gone, that
    // itself is the expiry signal, so we mark status="expired" in
    // storage and let the page's useFocus + onChanged listener pick
    // it up and show the "Reconnect" affordance.
    const token = await new Promise((resolve) => {
      chrome.identity.getAuthToken({ interactive: false }, (result) => {
        if (chrome.runtime.lastError || !result) {
          resolve(null);
          return;
        }
        resolve(typeof result === "string" ? result : result.token);
      });
    });
    if (!token) {
      if (google.status !== "expired") {
        await chrome.storage.local.set({
          [appKey]: {
            ...appState,
            integrations: {
              ...appState.integrations,
              google: { ...google, status: "expired" },
            },
          },
        });
      }
      return;
    }
    // Same time window the page uses (today − 1 day .. today + 6 days)
    // so the events we cache here match what CalendarPanel would fetch
    // on a cold open. A 401 anywhere flips the whole batch to "expired"
    // rather than a partial state.
    const now = Date.now();
    const timeMin = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const timeMax = new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString();
    const params = new URLSearchParams({
      timeMin,
      timeMax,
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "50",
    });
    const results = await Promise.all(
      selectedCalendars.map(async (cal) => {
        const res = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events?${params.toString()}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (res.status === 401) return { expired: true };
        if (!res.ok) return { events: [] };
        const data = await res.json();
        const items = Array.isArray(data.items) ? data.items : [];
        const events = items
          .filter((e) => e && e.start && e.start.dateTime && e.end && e.end.dateTime)
          .map((e) => ({
            id: e.id,
            title: e.summary || "(untitled)",
            start: e.start.dateTime,
            end: e.end.dateTime,
            calendar: cal.label,
            ...(e.location !== undefined ? { location: e.location } : {}),
            calendarId: cal.id,
          }));
        return { events };
      }),
    );
    if (results.some((r) => r.expired)) {
      if (google.status !== "expired") {
        await chrome.storage.local.set({
          [appKey]: {
            ...appState,
            integrations: {
              ...appState.integrations,
              google: { ...google, status: "expired" },
            },
          },
        });
      }
      return;
    }
    const events = results
      .flatMap((r) => r.events)
      .sort((a, b) => +new Date(a.start) - +new Date(b.start));
    await chrome.storage.local.set({
      [appKey]: {
        ...appState,
        events,
        integrations: {
          ...appState.integrations,
          google: { ...google, lastSyncedAt: new Date().toISOString() },
        },
      },
    });
  } catch (e) {
    // Swallow — the alarm will fire again in 2 minutes. No reason to
    // spam the user or the service-worker console for a transient
    // network blip; the next successful tick will reconcile.
  }
}
// Calendar-sync alarm is handled by the main onAlarm listener above.
