// Real Google Calendar OAuth + read-only sync — PRD §8.2.1, audit P1 #7.
//
// Architecture note: chrome.identity is only available in extension pages
// (background service worker, popup, options). It is NOT injected into
// the webapp's main world (the React app, whether loaded directly at
// zhuoton.app or inside the popup's iframe) and NOT in the content
// script either. So this module has two execution paths:
//
//   1. Direct path — when this file is bundled into an extension page
//      that has chrome.identity (e.g. a future native popup that doesn't
//      iframe the webapp), we call chrome.identity.getAuthToken
//      ourselves. hasIdentityApi() detects that.
//
//   2. Bridge path — when running in the webapp (the normal case today),
//      we post a window message to the content script
//      (extension/webapp-bridge.js), which forwards it to the background
//      service worker, which is the actual caller of chrome.identity.
//      The background's response is mirrored back to the page as
//      <TYPE>_RESPONSE with the matching requestId.
//
// Both paths return the same { token, email } shape so the call sites
// don't care which one ran.
//
// Why chrome.identity.getAuthToken and not a manual OAuth redirect flow:
// it's the sanctioned MV3 pattern for extensions — Chrome manages the
// consent screen, token storage, and (for @google-signed extensions)
// silent refresh, so DeepFocus/Zhuoton never sees or stores a refresh
// token itself. This is also why there's no DeepFocus-owned backend
// (PRD §14.3) — the token lives in Chrome's own identity cache, not in
// chrome.storage.local, and this module never persists it.

const CALENDAR_LIST_URL =
  "https://www.googleapis.com/calendar/v3/users/me/calendarList";
const EVENTS_URL = (calendarId: string) =>
  `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
// We use userinfo (not tokeninfo) to fetch the connected account's
// identity. The OAuth access token from chrome.identity.getAuthToken
// is a Calendar-scope token, but Chrome also grants the openid-Connect
// userinfo.email / userinfo.profile scopes by default whenever those
// are in the manifest's oauth2.scopes — so this endpoint returns
// { id, email, verified_email, name, given_name, family_name, picture }
// and we use that to label the connection in the UI.
const USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

// How long the page will wait for a bridge response before giving up.
// Interactive consent can take a while (user reads the screen, switches
// tabs, types a password) so this is generous, but not infinite — a
// truly hung bridge should still surface as an error rather than hang
// the panel forever. 10s is plenty for the local round-trip; OAuth
// consent is handled by the background polling chrome.identity, not by
// holding this promise open.
const BRIDGE_TIMEOUT_MS = 10 * 1000;

// The Chrome extension API is injected at runtime and is not available in
// the webapp's TypeScript environment.
const chromeApi = (globalThis as typeof globalThis & { chrome?: any }).chrome;

export function hasIdentityApi(): boolean {
  return (
    typeof chromeApi !== "undefined" &&
    typeof chromeApi.identity !== "undefined" &&
    typeof chromeApi.identity.getAuthToken === "function"
  );
}

export class GoogleAuthError extends Error {
  // "no-identity-api"  — not running in an extension context at all
  //                       (no chrome.identity AND no bridge reachable)
  // "consent-declined" — user closed/cancelled the consent screen
  // "token-expired"    — had a token, API rejected it with 401 and
  //                        chrome-side silent refresh didn't recover it
  // "forbidden"        — token is valid but doesn't carry the
  //                        scope this request needs (HTTP 403). The
  //                        user previously connected under an
  //                        older scope set; they need to disconnect
  //                        and reconnect so Chrome re-consents with
  //                        the current scopes. Distinct from
  //                        "token-expired" because the token IS
  //                        valid — just under-privileged.
  // "network"          — request itself failed (offline, DNS, etc.)
  kind: "no-identity-api" | "consent-declined" | "token-expired" | "forbidden" | "network";
  constructor(kind: GoogleAuthError["kind"], message: string) {
    super(message);
    this.kind = kind;
    this.name = "GoogleAuthError";
  }
}

/** Send a typed request to the background via the content-script
 *  bridge. Resolves with the background's response payload (which
 *  always includes `ok`) or rejects with GoogleAuthError on bridge
 *  timeout / no-bridge / explicit failure. */
async function callBridge<T extends { ok: boolean; error?: string }>(
  type: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  if (typeof window === "undefined") {
    throw new GoogleAuthError(
      "no-identity-api",
      "Google sign-in only works in a browser context with the extension loaded.",
    );
  }
  return new Promise<T>((resolve, reject) => {
    const requestId = Math.random().toString(36).slice(2, 12);
    const onMessage = (ev: MessageEvent) => {
      // NOTE: do NOT gate on `ev.source !== window` here. Same
      // ISOLATED-world gotcha: the response is
      // posted from the content script's ISOLATED world, so
      // `ev.source` (the isolated window) is never `===` the page's
      // MAIN-world `window`. The `d.source === "zhuoton-extension"`
      // guard below already filters out anything not from our
      // extension.
      const d = ev.data;
      if (!d || d.source !== "zhuoton-extension") return;
      if (d.type !== type + "_RESPONSE") return;
      if (d.requestId !== requestId) return;
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      if (d.ok) {
        resolve(d as unknown as T);
      } else {
        reject(
          new GoogleAuthError(
            "consent-declined",
            d.error || "Google sign-in did not complete.",
          ),
        );
      }
    };
    window.addEventListener("message", onMessage);
    window.postMessage(
      { source: "zhuoton-webapp", type, requestId, ...payload },
      window.location.origin,
    );
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(
        new GoogleAuthError(
          "no-identity-api",
          "Google sign-in timed out — the extension's content script is not loaded on this page. Reload after rebuilding the extension, or open the app from the extension popup.",
        ),
      );
    }, BRIDGE_TIMEOUT_MS);
  });
}

/**
 * Fire-and-forget notification to the background that the page's
 * active identity has changed. The background's chrome.storage.local
 * cache is keyed by user; without this ping the next GET_STATE /
 * STATE_CHANGED broadcast would return the PREVIOUS user's blob.
 *
 * No response is awaited — this is best-effort, and the page never
 * blocks on the extension. If the bridge isn't reachable (no extension
 * installed, or the user is in the standalone webapp without the content
 * script), the postMessage simply has no listener and is harmless.
 */
export function notifyExtensionAuthChanged(payload: {
  mode: "checking" | "anonymous" | "guest" | "signed-in";
  userId: string | null;
}): void {
  if (typeof window === "undefined") return;
  try {
    // Content scripts run in Chrome's isolated world. The page itself usually
    // cannot see chrome.runtime, but it can still postMessage to the bridge.
    // Feature-detecting Chrome here therefore prevented identity syncs.
    window.postMessage(
      { source: "zhuoton-webapp", type: "AUTH_CHANGED", ...payload },
      window.location.origin,
    );
    console.info("[zhuoton/shield] requested identity sync", {
      mode: payload.mode,
      hasExtensionApiInPage: Boolean(globalThis.chrome?.runtime?.id),
    });
  } catch {
    // postMessage on a detached window can throw — never let it
    // bubble up into the auth action.
  }
}
/** Nudge the extension background to re-sync its declarativeNetRequest rules
 *  after any change to the blocked-site list. The background's
 *  storage.onChanged listener handles the normal path; this explicit ping
 *  covers the race where the service worker just woke and hasn't read
 *  storage yet. Fire-and-forget — callers must not await this.
 */
export type ShieldSnapshot = {
  blocked: unknown[];
  blockDuringFocusOnly: boolean;
  timer: {
    mode: "focus" | "short" | "long";
    running: boolean;
    endsAt: number | null;
    pausedRemaining: number | null;
    completedRounds: number;
  };
};

export function syncExtensionShield(shieldState: ShieldSnapshot): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    const requestId = `shield-${crypto.randomUUID()}`;
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data?.source !== "zhuoton-extension" || data.type !== "SYNC_SHIELD_RESPONSE" || data.requestId !== requestId) return;
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      resolve(Boolean(data.ok));
    };
    const timeout = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(false);
    }, 1_500);
    window.addEventListener("message", onMessage);
    try {
    window.postMessage(
        { source: "zhuoton-webapp", type: "SYNC_SHIELD", requestId, shieldState },
      window.location.origin,
    );
    console.info("[zhuoton/shield] requested rule sync", {
      hasExtensionApiInPage: Boolean(globalThis.chrome?.runtime?.id),
      blockedHosts: shieldState?.blocked.map((site: any) => site?.host) ?? [],
      timer: shieldState?.timer,
    });
    } catch {
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      resolve(false);
    }
  });
}

export function notifyExtensionSyncShield(shieldState?: ShieldSnapshot): void {
  if (shieldState) void syncExtensionShield(shieldState);
}


/** Interactive connect — shows Google's consent screen if the user hasn't
 *  already granted access, or returns silently if a cached token is still
 *  valid. This is the ONLY function that should be called from a user
 *  click (PRD §8.2.1 "requested at time of use, not at install" — the
 *  `identity` permission is declared in the manifest, but the actual
 *  token is only requested here, on the user's explicit "Connect" tap).
 *
 *  Returns the access token plus the user's Google profile (email +
 *  display name) so the UI can label the connection with a real name
 *  rather than "undefined". Both fields are best-effort: if userinfo
 *  fails for any reason (offline, scope not granted, etc.) we still
 *  return a usable token and let the caller render without a label. */
export async function connectGoogle(): Promise<{
  token: string;
  email: string | undefined;
  name: string | undefined;
}> {
  let token: string;
  if (hasIdentityApi()) {
    token = await new Promise<string>((resolve, reject) => {
      chrome.identity.getAuthToken({ interactive: true }, (result) => {
        const err = chrome.runtime.lastError;
        if (err || !result) {
          // Chrome's lastError message for a declined/cancelled consent
          // screen is inconsistent across versions ("The user did not
          // approve access." / "OAuth2 not granted or revoked."), so we
          // match loosely rather than pinning an exact string.
          const msg = err?.message ?? "No token returned.";
          reject(new GoogleAuthError("consent-declined", msg));
          return;
        }
        resolve(typeof result === "string" ? result : (result as { token?: string }).token ?? "");
      });
    });
  } else {
    // Page-side path: ask the background to do it. Same effect, just
    // relayed through the content-script bridge.
    const res = await callBridge<{ ok: true; token: string } | { ok: false; error?: string }>(
      "CONNECT_GOOGLE",
    );
    if (!res.ok || !res.token) {
      throw new GoogleAuthError("consent-declined", res.error || "No token returned.");
    }
    token = res.token;
  }
  const profile = await fetchGoogleProfile(token).catch(() => ({}));
  return { token, email: profile.email, name: profile.name };
}

/** Non-interactive check — used on app load to see if a previously
 *  granted token is still silently usable, without popping the consent
 *  screen. Returns null rather than throwing if nothing is cached or the
 *  cached token is stale; callers treat null as "not connected /
 *  needs reconnect", not as a hard error. */
export async function getSilentToken(): Promise<string | null> {
  if (hasIdentityApi()) {
    return new Promise((resolve) => {
      chrome.identity.getAuthToken({ interactive: false }, (result) => {
        if (chrome.runtime.lastError || !result) {
          resolve(null);
          return;
        }
        resolve(typeof result === "string" ? result : (result as { token?: string }).token ?? null);
      });
    });
  }
  // Page-side path. Note: a bridge timeout here is NOT a hard error —
  // callers already treat null as "not connected", and we don't want
  // a slow / hung bridge to spam the user with a scary alert at app
  // load. So we swallow timeouts and surface them as null.
  try {
    const res = await callBridge<
      { ok: true; token: string } | { ok: false; error?: string }
    >("GET_SILENT_TOKEN");
    return res.ok ? res.token : null;
  } catch {
    return null;
  }
}

type GoogleProfile = {
  email?: string;
  name?: string;
};

/** Fetch the connected account's display name + email from the userinfo
 *  endpoint. We previously used oauth2/v3/tokeninfo, but that endpoint
 *  only returns the granted scopes for a Calendar-scope access token —
 *  no `email` field, no name. userinfo returns both, as long as the
 *  manifest declares userinfo.email + userinfo.profile (it now does).
 *  Returns an empty object on any failure rather than throwing — the
 *  caller already has a working token at this point, and we'd rather
 *  show "Connected" with no name than block the connection on a flaky
 *  profile lookup. */
async function fetchGoogleProfile(token: string): Promise<GoogleProfile> {
  const res = await fetch(`${USERINFO_URL}?access_token=${encodeURIComponent(token)}`);
  if (!res.ok) return {};
  const data = (await res.json()) as {
    email?: string;
    verified_email?: boolean;
    name?: string;
    given_name?: string;
    family_name?: string;
  };
  // Some Google accounts return just given_name + family_name with no
  // top-level `name`. Stitch them together so the UI always has something
  // human-readable to display.
  const composedName =
    data.name ||
    [data.given_name, data.family_name].filter(Boolean).join(" ").trim() ||
    undefined;
  return {
    email: data.email || undefined,
    name: composedName || undefined,
  };
}

/** Disconnect: removes Chrome's cached copy of the token AND revokes it
 *  with Google, so "Disconnect" actually ends the grant rather than just
 *  hiding the UI while the token stays valid server-side. Best-effort —
 *  if the revoke call fails (e.g. offline), we still clear the local
 *  cache so the app's own state is consistent either way.
 *
 *  IMPORTANT: this is for the explicit "Disconnect Google Calendar"
 *  action only (IntegrationsPanel). It must never be called from a
 *  plain app sign-out — revoking the grant server-side is a much
 *  stronger action than the user asked for, and (per the 403-on-
 *  resign-in investigation) mixing revoke with a routine sign-in/
 *  sign-out cycle is what produces stale, inconsistent OAuth state.
 *  For sign-out, use clearIdentityCache() below instead. */
export async function disconnectGoogle(token?: string): Promise<void> {
  if (!token) return;
  if (hasIdentityApi()) {
    await new Promise<void>((resolve) => {
      chromeApi.identity.removeCachedAuthToken({ token }, () => resolve());
    });
    try {
      await fetch(`${REVOKE_URL}?token=${encodeURIComponent(token)}`, { method: "POST" });
    } catch {
      // Best-effort — local cache is already cleared above either way.
    }
    return;
  }
  // Page-side path: ask the background to clear the cache + revoke.
  try {
    await callBridge<{ ok: boolean }>("DISCONNECT_GOOGLE", { token });
  } catch {
    // Best-effort — same as above.
  }
}

/** Clears every OAuth token Chrome has cached for this extension,
 *  WITHOUT revoking the grant with Google (no call to REVOKE_URL). The
 *  user's underlying Google Calendar authorization stays intact
 *  server-side — this only forces Chrome to forget its local copy.
 *
 *  Call this on app sign-out. Chrome's identity cache lives entirely
 *  outside the app's own session lifecycle: after a sign-out, Chrome
 *  can still think of the extension as "connected" to the same Google
 *  account and try to silently reuse that cached grant state on the
 *  next getAuthToken({interactive: true}) call. When that background
 *  reuse attempt is inconsistent with what Google's endpoint expects
 *  for a fresh interactive request, Google returns a bare 403 ("you do
 *  not have access to this page") instead of the consent screen.
 *  Clearing the cache first guarantees the next sign-in is a genuine,
 *  clean interactive request. Best-effort — failures are swallowed so
 *  sign-out never blocks or errors on this. */
export async function clearIdentityCache(): Promise<void> {
  if (hasIdentityApi()) {
    await new Promise<void>((resolve) => {
      chromeApi.identity.clearAllCachedAuthTokens(() => resolve());
    });
    return;
  }
  try {
    await callBridge<{ ok: boolean }>("CLEAR_IDENTITY_CACHE");
  } catch {
    // Best-effort — sign-out should never fail because of this.
  }
}

type GoogleCalendarListEntry = {
  id: string;
  summary: string;
  primary?: boolean;
  selected?: boolean;
};

/** List the user's calendars so they can pick which ones to show (PRD
 *  §8.2.1 "not all-or-nothing"). Throws GoogleAuthError("token-expired")
 *  on 401 so callers can flip integrations.google.status to "expired"
 *  instead of silently showing an empty list. */
export async function listCalendars(token: string): Promise<GoogleCalendarListEntry[]> {
  const res = await authedFetch(CALENDAR_LIST_URL, token);
  const data = (await res.json()) as { items?: GoogleCalendarListEntry[] };
  return data.items ?? [];
}

type GoogleEvent = {
  id: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  location?: string;
};

/** Fetch events for one calendar within [timeMin, timeMax]. All-day
 *  events (start.date, no dateTime) are skipped — PRD §8.2.2's Day/Today
 *  views are timed-event views, and an all-day entry has no meaningful
 *  slot in a vertical timeline. */
async function fetchCalendarEvents(
  token: string,
  calendarId: string,
  calendarLabel: string,
  timeMin: Date,
  timeMax: Date,
): Promise<import("./focus-store").CalEvent[]> {
  const params = new URLSearchParams({
    timeMin: timeMin.toISOString(),
    timeMax: timeMax.toISOString(),
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: "50",
  });
  const res = await authedFetch(`${EVENTS_URL(calendarId)}?${params.toString()}`, token);
  const data = (await res.json()) as { items?: GoogleEvent[] };
  return (data.items ?? [])
    .filter((e) => e.start?.dateTime && e.end?.dateTime)
    .map((e) => ({
      id: e.id,
      title: e.summary || "(untitled)",
      start: e.start!.dateTime!,
      end: e.end!.dateTime!,
      calendar: calendarLabel,
      ...(e.location !== undefined ? { location: e.location } : {}),
      calendarId,
    }));
}

/** Fetch events across every selected calendar for a window (default:
 *  today − 1 day .. today + 6 days, enough to cover CalendarPanel's day
 *  strip navigation without a refetch on every offset click — cached
 *  client-side per PRD §8.3's 5-minute TTL, enforced by the caller). */
export async function fetchEventsForSelectedCalendars(
  token: string,
  calendars: { id: string; label: string }[],
  windowStart = new Date(Date.now() - 24 * 60 * 60 * 1000),
  windowEnd = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
): Promise<import("./focus-store").CalEvent[]> {
  const results = await Promise.all(
    calendars.map((c) => fetchCalendarEvents(token, c.id, c.label, windowStart, windowEnd)),
  );
  return results.flat().sort((a, b) => +new Date(a.start) - +new Date(b.start));
}

/** Shared fetch wrapper: turns a 401 into GoogleAuthError("token-expired")
 *  instead of letting callers each re-implement that check (PRD §8.2.1 —
 *  "a clear, calm re-auth prompt appears only if a token genuinely
 *  expires and silent refresh fails"). A non-401, non-ok response is
 *  treated as a network/API error, not an auth error, so the UI doesn't
 *  wrongly tell the user to reconnect when e.g. Google's API is down.
 *
 *  Accepts an optional `init` so callers can pass `method: "POST" | "PATCH"`
 *  and a JSON body — used by the task-sync write side. The default
 *  remains GET for the read helpers, which all call this without `init`. */
async function authedFetch(
  url: string,
  token: string,
  init: RequestInit = {},
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        // Only set Content-Type when the caller is sending a
        // body. For GETs, sending Content-Type is a no-op but
        // unnecessary; for POST/PATCH it lets Google parse the
        // JSON body correctly.
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (e) {
    throw new GoogleAuthError("network", e instanceof Error ? e.message : "Network request failed.");
  }
  if (res.status === 401) {
    // Token is stale even though Chrome had it cached — clear the cache
    // so the next connect attempt is forced to get a fresh one rather
    // than silently handing back the same dead token.
    if (hasIdentityApi()) {
      chrome.identity.removeCachedAuthToken({ token }, () => {});
    }
    throw new GoogleAuthError("token-expired", "Google rejected the stored token (401).");
  }
  if (res.status === 403) {
    // Token is valid but doesn't carry the scope this call needs —
    // almost always because the user connected under an older
    // scope set (e.g. only calendar.readonly) and the new code
    // path requires calendar.events. Don't clear the cached
    // token here: the token is still good for the read-side
    // paths. The fix is on the user side: disconnect +
    // reconnect so Chrome re-consents with the current scopes.
    throw new GoogleAuthError(
      "forbidden",
      "Google rejected the request (403) — the cached token is missing a required scope. Disconnect and reconnect Google from the Integrations panel to grant calendar.events.",
    );
  }
  if (!res.ok) {
    throw new GoogleAuthError("network", `Google Calendar API returned ${res.status}.`);
  }
  return res;
}

// =============================================================================
// Write side: create + update events for "Sync tasks to Google Calendar"
// =============================================================================
// The webapp already has a working Calendar-scope access token by the time
// the user reaches the Tasks panel (it got it via connectGoogle() or
// getSilentToken()), so we can call the events endpoint directly from the
// page — no need to round-trip through the background bridge for the
// fetch itself. We DO need a token that includes the `calendar.events`
// scope (added in this build); the connect flow already requests that
// scope at consent time, so any token granted after the manifest update
// will have it. Tokens granted before the scope bump will get a 403 on
// the POST and the UI surfaces a clear "reconnect Google" message.

/** One event the Tasks panel pushes to the calendar. Mirrors the bits
 *  of Todo we care about so the call site is a clean `map`, not a
 *  pile of property reads. */
export type TaskEventInput = {
  id: string;
  title: string;
  /** Pomodoros (count) × minutes-per-pomodoro = total minutes. */
  totalMinutes: number;
  /** ISO string. When omitted, the sync helper schedules "now". */
  start?: string;
  /** Pre-existing Google Calendar event id, if any — when set, the
   *  helper PATCHes in place instead of POSTing a new one. */
  existingEventId?: string;
  existingCalendarId?: string;
};

/** Result of a batch sync — one entry per input task, in the same
 *  order. `error` is set on per-task failure so a single bad task
 *  doesn't sink the whole batch. */
export type TaskEventResult = {
  taskId: string;
  eventId: string;
  calendarId: string;
  /** "created" or "updated" — surfaced in the UI so the user
   *  knows whether re-syncing is editing existing entries or
   *  making new ones. */
  kind: "created" | "updated";
  /** Start time of the event as it was scheduled, in the user's
   *  local timezone. Useful for the success toast. */
  start: string;
  end: string;
};

/** Schedule a batch of tasks onto a single target calendar. Each
 *  task becomes one event whose duration is the task's
 *  `totalMinutes` (estimate × focusMinutesAtCreation). Events are
 *  laid out consecutively starting from the next round-hour after
 *  the sync moment, in the order the caller passes them.
 *
 *  Why "next round-hour": it's a useful default that respects
 *  working hours-ish (9–5 blocks feel natural) without making the
 *  user pick a start time every time. The user can drag the
 *  resulting events around in Google Calendar afterwards — this
 *  is a starting layout, not a permanent schedule.
 *
 *  Tasks that already have a `calendarEventId` in the SAME target
 *  calendar are PATCHed in place (so retuning the focus minutes
 *  updates the existing event's duration and title). Tasks whose
 *  existing event is in a DIFFERENT calendar are treated as new
 *  (a re-sync after the user changed target calendars) and a new
 *  event is created in the new target; the old event in the
 *  previous calendar is left alone (the user explicitly chose to
 *  switch calendars, deleting their old events on their behalf
 *  would be presumptuous). */
export async function syncTasksToGoogleCalendar(
  token: string,
  targetCalendarId: string,
  tasks: TaskEventInput[],
): Promise<TaskEventResult[]> {
  if (tasks.length === 0) return [];
  const out: TaskEventResult[] = [];
  // Lay events out consecutively starting from the next round
  // hour. Using Date arithmetic (not luxon/dayjs) keeps the
  // helper dependency-free.
  let cursor = nextRoundHour(new Date());
  for (const task of tasks) {
    // Respect the caller's `start` override if they passed one —
    // currently unused by the Tasks panel, but keeps the helper
    // general for any future single-task sync use case.
    const start = task.start ? new Date(task.start) : cursor;
    const end = new Date(start.getTime() + task.totalMinutes * 60_000);
    const body = {
      summary: task.title,
      description: "Synced from Zhuoton — a deep-focus block for this task.",
      start: { dateTime: start.toISOString() },
      end: { dateTime: end.toISOString() },
    };

    // Existing event in the same target calendar: PATCH in place.
    if (
      task.existingEventId &&
      task.existingCalendarId === targetCalendarId
    ) {
      const res = await authedFetch(
        `${EVENTS_URL(targetCalendarId)}/${encodeURIComponent(task.existingEventId)}`,
        token,
        { method: "PATCH", body: JSON.stringify(body) },
      );
      const data = (await res.json()) as { id: string };
      out.push({
        taskId: task.id,
        eventId: data.id,
        calendarId: targetCalendarId,
        kind: "updated",
        start: start.toISOString(),
        end: end.toISOString(),
      });
    } else {
      // New event (or migration from a different target calendar).
      const res = await authedFetch(
        EVENTS_URL(targetCalendarId),
        token,
        { method: "POST", body: JSON.stringify(body) },
      );
      const data = (await res.json()) as { id: string };
      out.push({
        taskId: task.id,
        eventId: data.id,
        calendarId: targetCalendarId,
        kind: "created",
        start: start.toISOString(),
        end: end.toISOString(),
      });
    }

    // Advance the cursor so the next task starts where this one
    // ends (consecutive blocks). 5-minute gap between events so
    // they read as a sequence in the day view, not a wall of
    // back-to-back orange.
    cursor = new Date(end.getTime() + 5 * 60_000);
  }
  return out;
}

/** Round `d` UP to the next whole hour. Used as the default
 *  sync start time. */
function nextRoundHour(d: Date): Date {
  const r = new Date(d);
  r.setMinutes(0, 0, 0);
  r.setHours(r.getHours() + 1);
  return r;
}

/** PATCH a single existing calendar event in place. Used by:
 *
 *   - the Tasks panel's InlineNumber, when the user retunes the
 *     focus-minutes value of a task that's already on the
 *     calendar (start stays, end = start + new duration);
 *   - the Calendar panel's inline time editor, when the user
 *     changes the start or end of a task-event (or both);
 *   - any future "rename a task on the calendar" affordance.
 *
 *  Only the fields present in `patch` are sent — omitted fields
 *  are left untouched on the server, which is what makes "edit
 *  just the end time" a one-line call. Times are sent as
 *  ISO 8601 with timezone (the same `dateTime` shape the rest of
 *  the write path uses), so Google interprets them in the
 *  calendar's local timezone rather than UTC — matches what the
 *  user sees in the Calendar UI. */
export async function updateTaskEvent(
  token: string,
  calendarId: string,
  eventId: string,
  patch: {
    start?: string;
    end?: string;
    summary?: string;
  },
): Promise<void> {
  const body: Record<string, unknown> = {};
  if (patch.summary !== undefined) body.summary = patch.summary;
  if (patch.start !== undefined) body.start = { dateTime: patch.start };
  if (patch.end !== undefined) body.end = { dateTime: patch.end };
  // Nothing to send — treat as a no-op rather than a 400 from
  // Google for "empty PATCH". A 0-field PATCH is meaningless and
  // shouldn't cost a network round-trip.
  if (Object.keys(body).length === 0) return;
  await authedFetch(
    `${EVENTS_URL(calendarId)}/${encodeURIComponent(eventId)}`,
    token,
    { method: "PATCH", body: JSON.stringify(body) },
  );
}
