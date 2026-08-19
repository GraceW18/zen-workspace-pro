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
chrome.storage.local.get(ACTIVE_AUTH_KEY, (got) => {
  if (got && got[ACTIVE_AUTH_KEY]) {
    activeIdentity = got[ACTIVE_AUTH_KEY];
  }
});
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
  if (activeIdentity.mode === "anonymous") {
    // Anonymous: do not write to storage. Without this guard, a stale
    // background after a sign-out could persist the previous user's
    // edits back into a shared blob.
  } else {
    await chrome.storage.local.set({ timerState, [appKey]: appState });
  }
  await syncShield(next);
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
async function syncShield(state) {
  const shouldBlock = state.blockDuringFocusOnly
    ? state.running && state.mode === "focus"
    : true;
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((r) => r.id);
  const addRules = shouldBlock
    ? (state.blocked || [])
        .filter((b) => b.enabled)
        .map((b, i) => ({
          id: i + 1,
          priority: 1,
          action: {
            type: "redirect",
            redirect: { extensionPath: "/blocked.html?host=" + encodeURIComponent(b.host) },
          },
          condition: { urlFilter: "||" + b.host, resourceTypes: ["main_frame"] },
        }))
    : [];
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}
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
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "zhuoton-interval") return;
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
// ── Anytype bridge ──────────────────────────────────────────────────────────
//
// The Anytype desktop app exposes a localhost HTTP API (default
// localhost:31009) that the webapp page cannot reach — it lives in a
// different origin and the page has no host permissions. So the page
// (anytype-bridge.ts) posts message types over the existing
// content-script bridge and we perform the actual fetches here in the
// service worker, which is the only context the manifest grants
// http://localhost:31009/* to.
//
// Auth shape: a 4-digit code challenge (POST /v1/auth/challenges
// returns a challenge_id; the user reads the 4-digit code from the
// Anytype desktop app's own auth dialog, then we POST
// /v1/auth/api_keys with {challenge_id, code} and get back an api_key).
// The api_key is stored in chrome.storage.local under "anytypeApiKey"
// — never in the per-identity appState slot, because the API key is
// bound to the local Anytype install (not the Zhuoton user) and is
// shared across Zhuoton identities on the same machine.
//
// On disconnect we drop the api_key + the cached space list but do
// NOT call any revoke endpoint (Anytype's local API has no
// token-revoke concept — the key just stops being usable when the
// user logs out of Anytype, or when the user explicitly deletes the
// key from Anytype's API settings).
const ANYTYPE_BASE = "http://localhost:31009";
const ANYTYPE_API_KEY_STORAGE = "anytypeApiKey";
const ANYTYPE_SPACES_CACHE_STORAGE = "anytypeSpacesCache";
function readAnytypeApiKey() {
  return new Promise((resolve) => {
    chrome.storage.local.get(ANYTYPE_API_KEY_STORAGE, (got) => {
      resolve(got && got[ANYTYPE_API_KEY_STORAGE] ? got[ANYTYPE_API_KEY_STORAGE] : null);
    });
  });
}
function writeAnytypeApiKey(apiKey) {
  return new Promise((resolve) => {
    if (apiKey) {
      chrome.storage.local.set({ [ANYTYPE_API_KEY_STORAGE]: apiKey }, () => resolve());
    } else {
      chrome.storage.local.remove(ANYTYPE_API_KEY_STORAGE, () => resolve());
    }
  });
}
function readAnytypeSpacesCache() {
  return new Promise((resolve) => {
    chrome.storage.local.get(ANYTYPE_SPACES_CACHE_STORAGE, (got) => {
      resolve(got && got[ANYTYPE_SPACES_CACHE_STORAGE] ? got[ANYTYPE_SPACES_CACHE_STORAGE] : null);
    });
  });
}
function writeAnytypeSpacesCache(spaces) {
  return new Promise((resolve) => {
    if (Array.isArray(spaces)) {
      chrome.storage.local.set(
        { [ANYTYPE_SPACES_CACHE_STORAGE]: { spaces, cachedAt: new Date().toISOString() } },
        () => resolve(),
      );
    } else {
      chrome.storage.local.remove(ANYTYPE_SPACES_CACHE_STORAGE, () => resolve());
    }
  });
}
// Anytype API version header. The API is versioned per release
// (2025-11-08 is current); pinning it here makes a future Anytype
// upgrade that breaks the shape a loud failure on the first call
// rather than a silent mismatch.
const ANYTYPE_VERSION = "2025-11-08";
async function anytypeFetch(path, { method = "GET", body, apiKey, timeoutMs = 8000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = {
      "Anytype-Version": ANYTYPE_VERSION,
      Accept: "application/json",
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${ANYTYPE_BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}
// Translate a fetch failure into a structured error kind the page can
// render with the right copy. Distinguishing these is what lets the
// UI say "open the Anytype desktop app" (no-anytype) vs "your API
// key expired, reconnect" (auth) vs "Anytype is unresponsive" (network)
// without the user having to guess.
function classifyAnytypeError(e) {
  const msg = e instanceof Error ? e.message : String(e);
  if (/aborted|abort/i.test(msg)) {
    return { kind: "network", message: "Anytype did not respond in time. Is the desktop app running and idle?" };
  }
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return { kind: "no-anytype", message: "Can't reach Anytype. Open the Anytype desktop app and try again." };
  }
  return { kind: "network", message: msg };
}
// POST /v1/auth/challenges — returns the challenge_id the user must
// match against the 4-digit code shown in the Anytype desktop app.
async function handleAnytypeChallenge(payload, sendResponse) {
  try {
    const appName = (payload && typeof payload.appName === "string" && payload.appName.trim())
      ? payload.appName.trim()
      : "Zhuoton";
    const res = await anytypeFetch("/v1/auth/challenges", {
      method: "POST",
      body: { app_name: appName },
    });
    if (!res.ok) {
      sendResponse({ ok: false, kind: "network", error: `Anytype challenge endpoint returned ${res.status}.` });
      return;
    }
    const data = await res.json();
    if (!data || typeof data.challenge_id !== "string") {
      sendResponse({ ok: false, kind: "network", error: "Anytype challenge response missing challenge_id." });
      return;
    }
    sendResponse({ ok: true, challengeId: data.challenge_id });
  } catch (e) {
    const err = classifyAnytypeError(e);
    sendResponse({ ok: false, ...err });
  }
}
// POST /v1/auth/api_keys — exchanges challenge_id + 4-digit code for
// the persistent api_key. On success we cache the key in
// chrome.storage.local so subsequent calls don't need to re-challenge.
async function handleAnytypeCreateApiKey(payload, sendResponse) {
  try {
    const challengeId = payload && typeof payload.challengeId === "string" ? payload.challengeId : null;
    const code = payload && typeof payload.code === "string" ? payload.code.trim() : null;
    if (!challengeId || !code) {
      sendResponse({ ok: false, kind: "auth", error: "Both a challenge id and the 4-digit code are required." });
      return;
    }
    if (!/^\d{4}$/.test(code)) {
      sendResponse({ ok: false, kind: "auth", error: "The code from Anytype is exactly 4 digits." });
      return;
    }
    const res = await anytypeFetch("/v1/auth/api_keys", {
      method: "POST",
      body: { challenge_id: challengeId, code },
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      // Most common cause: the user typed the wrong 4 digits, or the
      // challenge expired. Anytype's exact status code varies between
      // versions; 400 / 401 / 403 all map to "your input is wrong" in
      // the UI.
      sendResponse({ ok: false, kind: "auth", error: "Anytype rejected the 4-digit code. Double-check the digits shown in the Anytype desktop app and try again." });
      return;
    }
    if (!res.ok) {
      sendResponse({ ok: false, kind: "network", error: `Anytype returned ${res.status} when creating the API key.` });
      return;
    }
    const data = await res.json();
    if (!data || typeof data.api_key !== "string") {
      sendResponse({ ok: false, kind: "network", error: "Anytype response missing api_key." });
      return;
    }
    await writeAnytypeApiKey(data.api_key);
    // Invalidate any stale space cache from a previous connection.
    await writeAnytypeSpacesCache(null);
    sendResponse({ ok: true });
  } catch (e) {
    const err = classifyAnytypeError(e);
    sendResponse({ ok: false, ...err });
  }
}
// Generic authenticated Anytype API call — page sends method + path +
// optional body, we attach the bearer token and forward. This is the
// hot path for listSpaces / createObject and any future read or write
// the page needs.
async function handleAnytypeApiCall(payload, sendResponse) {
  try {
    const apiKey = await readAnytypeApiKey();
    if (!apiKey) {
      sendResponse({ ok: false, kind: "auth", error: "Not connected to Anytype. Click Connect in the Integrations panel first." });
      return;
    }
    const method = (payload && typeof payload.method === "string") ? payload.method.toUpperCase() : "GET";
    const path = payload && typeof payload.path === "string" ? payload.path : null;
    if (!path || !path.startsWith("/")) {
      sendResponse({ ok: false, kind: "network", error: "Anytype API call needs an absolute path starting with '/'." });
      return;
    }
    const res = await anytypeFetch(path, {
      method,
      body: payload.body,
      apiKey,
    });
    if (res.status === 401 || res.status === 403) {
      // The cached api_key is no longer valid (user logged out of
      // Anytype, or deleted the key from Anytype's settings). Drop
      // the key so the page is forced back to the connect flow on
      // its next render — a "still thinks it's connected" state
      // would be worse than an honest disconnect.
      await writeAnytypeApiKey(null);
      await writeAnytypeSpacesCache(null);
      sendResponse({ ok: false, kind: "auth", error: "Anytype rejected the API key. Reconnect from the Integrations panel." });
      return;
    }
    // Pass through the raw body — some endpoints (object creation)
    // return the created object, some (space listing) return a
    // typed array. The page-side wrapper knows which shape it
    // expects and parses accordingly. We do NOT pre-parse here
    // because JSON parse failure on Anytype's side would mask the
    // upstream status code.
    const text = await res.text();
    sendResponse({
      ok: res.ok,
      status: res.status,
      body: text,
      // Refresh the space cache opportunistically whenever the
      // page lists spaces. Any other call type returns the cache
      // untouched.
      ...(path === "/v1/spaces" && res.ok ? { refreshSpacesCache: true } : {}),
    });
    if (path === "/v1/spaces" && res.ok) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && Array.isArray(parsed.data)) {
          await writeAnytypeSpacesCache(parsed.data);
        }
      } catch {
        // Body wasn't JSON; skip the cache update.
      }
    }
  } catch (e) {
    const err = classifyAnytypeError(e);
    sendResponse({ ok: false, ...err });
  }
}
// Forget the cached api_key + space cache. Called from the
// IntegrationsPanel "Disconnect" button. Doesn't try to talk to
// Anytype — there's no revoke endpoint, and the local key just
// stops working the moment Anytype's desktop app is signed out.
async function handleAnytypeDisconnect(_payload, sendResponse) {
  await writeAnytypeApiKey(null);
  await writeAnytypeSpacesCache(null);
  sendResponse({ ok: true });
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
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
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
    else if (msg.type === "ANYTYPE_CHALLENGE") {
      handleAnytypeChallenge(msg, sendResponse);
      return;
    }
    else if (msg.type === "ANYTYPE_CREATE_API_KEY") {
      handleAnytypeCreateApiKey(msg, sendResponse);
      return;
    }
    else if (msg.type === "ANYTYPE_API_CALL") {
      handleAnytypeApiCall(msg, sendResponse);
      return;
    }
    else if (msg.type === "ANYTYPE_DISCONNECT") {
      handleAnytypeDisconnect(msg, sendResponse);
      return;
    }
    else sendResponse(null);
  })();
  return true; // keep the message channel open for async sendResponse
});
chrome.runtime.onInstalled.addListener(async () => {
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
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "zhuoton-calendar-sync") {
    void syncCalendarInBackground();
  }
});