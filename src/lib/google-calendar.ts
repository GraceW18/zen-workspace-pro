// Only operation results cross the bridge. Chrome owns the Google credentials.
const BRIDGE_TIMEOUT_MS = 30_000;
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
    const requestId = crypto.randomUUID();
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== location.origin || ev.source !== window) return;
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
            d.kind ?? "consent-declined",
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
    }, payload["operation"] === "connect" ? 120_000 : BRIDGE_TIMEOUT_MS);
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
      if (event.origin !== location.origin || event.source !== window) return;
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


async function calendar<T>(operation: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await callBridge<{ ok: true; value: T }>("CALENDAR", { operation, args });
  return result.value;
}

export function connectGoogle() {
  return calendar<{ email?: string; name?: string }>("connect");
}

export async function hasCalendarAccess() {
  return calendar<boolean>("status");
}

export async function disconnectGoogle() {
  await calendar("disconnect");
}

export async function clearIdentityCache() {
  await callBridge("CLEAR_IDENTITY_CACHE");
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
export async function listCalendars(): Promise<GoogleCalendarListEntry[]> {
  return calendar<GoogleCalendarListEntry[]>("list");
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
  calendarId: string,
  calendarLabel: string,
  timeMin: Date,
  timeMax: Date,
): Promise<import("./focus-store").CalEvent[]> {
  const events = await calendar<GoogleEvent[]>("events", {
    calendarId, timeMin: timeMin.toISOString(), timeMax: timeMax.toISOString(),
  });
  return events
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
  calendars: { id: string; label: string }[],
  windowStart = new Date(Date.now() - 24 * 60 * 60 * 1000),
  windowEnd = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
): Promise<import("./focus-store").CalEvent[]> {
  const results = await Promise.all(
    calendars.map((c) => fetchCalendarEvents(c.id, c.label, windowStart, windowEnd)),
  );
  return results.flat().sort((a, b) => +new Date(a.start) - +new Date(b.start));
}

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
      const data = await calendar<{ id: string }>("update", {
        calendarId: targetCalendarId, eventId: task.existingEventId, body,
      });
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
      const data = await calendar<{ id: string }>("create", {
        calendarId: targetCalendarId, body,
      });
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
  calendarId: string,
  eventId: string,
  patch: {
    start?: string;
    end?: string;
    summary?: string;
  },
): Promise<void> {
  const body: Record<string, unknown> = {};
  if (patch.summary !== undefined) body["summary"] = patch.summary;
  if (patch.start !== undefined) body["start"] = { dateTime: patch.start };
  if (patch.end !== undefined) body["end"] = { dateTime: patch.end };
  // Nothing to send — treat as a no-op rather than a 400 from
  // Google for "empty PATCH". A 0-field PATCH is meaningless and
  // shouldn't cost a network round-trip.
  if (Object.keys(body).length === 0) return;
  await calendar("update", { calendarId, eventId, body });
}
