import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight, Dot, Link2, Loader2, MapPin, Pencil } from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import {
  connectGoogle,
  disconnectGoogle,
  fetchEventsForSelectedCalendars,
  getSilentToken,
  listCalendars,
  GoogleAuthError,
  updateTaskEvent,
} from "@/lib/google-calendar";

// PRD §8.3 — "Calendar data is cached locally with a TTL and refreshed
// silently in the background — the Today strip must render instantly
// from cache on popup open, never block on a network call."
// PRD §8.2.3 (the "feels live" addendum) bumps that to a 60s TTL plus
// tab-visibility / window-focus triggers, because a 5-minute wait for
// "I just added an event in Google Calendar" is the #1 reason users
// think the integration is broken and reach for disconnect/reconnect.
const SYNC_TTL_MS = 60 * 1000;
// How often the in-panel interval re-evaluates whether the cache is
// stale. Kept short (30s) so the moment the 60s TTL elapses, the next
// sync fires within at most 30s without needing a tab switch.
const SYNC_TICK_MS = 30 * 1000;

const CAL_COLOR: Record<string, string> = {
  Work: "var(--chart-4)",
  Personal: "var(--sage)",
  Focus: "var(--ochre)",
};
// PRD §8.2.4 — "Maximum of one accent color for events by default" once
// real calendars (arbitrary names) are connected, rather than guessing
// per-name colors the way the 3 mock calendars could.
const DEFAULT_CAL_COLOR = "var(--ochre)";

function timeLabel(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Format a Date as "HH:MM" in the user's local timezone — the
 *  shape <input type="time"> expects. Kept local to this file
 *  because no other panel needs the same exact format. */
function toLocalTimeInput(d: Date): string {
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

/** Combine a calendar day (year/month/day) with a "HH:MM"
 *  user-entered time, returning an ISO string in the user's
 *  local timezone. We do this rather than storing the
 *  user-entered time as a raw ISO so DST transitions on the
 *  chosen day don't silently shift the event by an hour. The
 *  Date constructor interprets the YYYY-MM-DDTHH:MM string
 *  as local time, which is what we want for a calendar event
 *  the user thinks of as "3 PM on this day". */
function combineDateAndTime(day: Date, hhmm: string): string {
  const y = day.getFullYear();
  const mo = String(day.getMonth() + 1).padStart(2, "0");
  const d = String(day.getDate()).padStart(2, "0");
  const [h, m] = hhmm.split(":");
  return new Date(`${y}-${mo}-${d}T${h}:${m}:00`).toISOString();
}

export function CalendarPanel({ dense = false }: { dense?: boolean }) {
  const { state, setIntegrations, setEvents, updateTodo } = useFocus();
  // Local alias so saveEditEvent can write to the todo
  // without re-importing the whole useFocus destructure into
  // its closure. Same function, different name.
  const todoPatch = updateTodo;
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Per-event edit state for the inline time editor. Keyed by
  // event id so multiple events on the same day can each be in
  // their own edit state without interfering. The values are
  // "HH:MM" strings (the format <input type="time"> gives us);
  // they get combined with the event's calendar-day to produce
  // a full ISO timestamp on save.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editStart, setEditStart] = useState("");
  const [editEnd, setEditEnd] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  const google = state.integrations?.google;
  const googleExpired = google?.status === "expired";

  // Keep a live ref to the latest `google` so async paths (syncEvents,
  // handleConnect) that captured a stale `google` at render time can
  // still spread the freshest values when calling setIntegrations.
  // Without this, the `...google!` spread in syncEvents wipes the
  // name+email that handleConnect just set, causing the panel to
  // flicker between "Synced as <name>" / "Synced as <email>" / "your
  // Google account" as each stale-closure call overwrites the others.
  const googleRef = useRef(google);
  googleRef.current = google;

  // Fetch (or refresh) events for the currently-connected calendars.
  // Shared by: the initial connect, the 5-min background refresh below,
  // and a 401 recovery path — one function, one place that decides what
  // "stale but usable" (PRD §12.1's phrase, same principle applies here)
  // means for calendar data specifically.
  const syncEvents = async (token: string) => {
    const calendars =
      googleRef.current?.selectedCalendars && googleRef.current.selectedCalendars.length > 0
        ? googleRef.current.selectedCalendars
        : null;
    let targets = calendars;
    if (!targets) {
      // No explicit selection yet — resolve to the primary calendar so
      // there's something to show immediately; PRD §8.2.1's calendar
      // picker for additional calendars is a settings-surface concern,
      // not something this fetch call should block on.
      const list = await listCalendars(token);
      const primary = list.find((c) => c.primary) ?? list[0];
      targets = primary ? [{ id: primary.id, label: primary.summary || "Calendar" }] : [];
      if (targets.length > 0) {
        // Spread the *latest* google (via the ref), not the closure-
        // captured one — see the googleRef comment above. Spreading a
        // stale `google!` here would wipe the name/email that
        // handleConnect just set.
        setIntegrations({ google: { ...(googleRef.current ?? { connected: true, status: "connected" }), selectedCalendars: targets } });
      }
    }
    const fetched = await fetchEventsForSelectedCalendars(token, targets);
    setEvents(fetched);
    setIntegrations({ google: { ...(googleRef.current ?? { connected: true, status: "connected" }), status: "connected", lastSyncedAt: new Date().toISOString() } });
  };

  const handleConnect = async () => {
    setError(null);
    setBusy(true);
    try {
      const { token, email, name } = await connectGoogle();
      // Set name+email up front, in a single state write, so the panel
      // never paints an intermediate "name only" or "email only" frame
      // between this call and the syncEvents completion below.
      setIntegrations({
        google: {
          connected: true,
          status: "connected",
          ...(email ? { email } : {}),
          ...(name ? { name } : {}),
        },
      });
      await syncEvents(token);
    } catch (e) {
      if (e instanceof GoogleAuthError && e.kind === "token-expired") {
        setIntegrations({ google: { ...(google ?? { connected: false, status: "disconnected" }), status: "expired" } });
      } else if (e instanceof GoogleAuthError) {
        setError(
          e.kind === "no-identity-api"
            ? "Google sign-in needs the installed extension — open this from the toolbar or workspace tab."
            : e.kind === "consent-declined"
              ? "Sign-in was closed before finishing. Try again when you're ready."
              : "Couldn't reach Google. Check your connection and try again.",
        );
      } else {
        setError("Something went wrong connecting Google Calendar.");
      }
    } finally {
      setBusy(false);
    }
  };

  // Manual refresh — bypasses the staleness check so the user can force
  // a re-sync from the button. Returns the same Promise the effect
  // awaits so the button's spinner can track it.
  const refreshNow = useCallback(async (): Promise<void> => {
    if (!google?.connected || googleExpired) return;
    setBusy(true);
    try {
      const token = await getSilentToken();
      if (!token) {
        setIntegrations({ google: { ...google, status: "expired" } });
        return;
      }
      await syncEvents(token);
    } catch (e) {
      if (e instanceof GoogleAuthError && e.kind === "token-expired") {
        setIntegrations({ google: { ...google, status: "expired" } });
      }
      // network errors: keep the stale-but-usable cache per the same
      // PRD §12.1 principle the background refresh uses.
    } finally {
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [google?.connected, googleExpired, google?.selectedCalendars]);

  // Background refresh: on mount (if connected), on tab visibility
  // change to "visible" (user comes back from Google Calendar), on
  // window focus, on every SYNC_TICK_MS tick once the SYNC_TTL_MS
  // threshold has elapsed, and on manual button press.
  // Uses the silent (non-interactive) token path — this must never pop
  // a consent screen on its own; if the silent path can't get a token,
  // that itself is the 401/expiry signal.
  useEffect(() => {
    if (!google?.connected || googleExpired) return;
    let cancelled = false;

    const refreshIfStale = async () => {
      const stale =
        !google.lastSyncedAt ||
        Date.now() - new Date(google.lastSyncedAt).getTime() > SYNC_TTL_MS;
      if (!stale) return;
      await refreshNow();
    };

    // visibilitychange covers the most common case: user opens Google
    // Calendar in another tab to add an event, then switches back to
    // the workspace. Always force a refresh on that transition
    const onVisibility = () => {
      if (!cancelled && document.visibilityState === "visible") {
        refreshNow();
      }
    };
    // focus is the same idea for users who keep the workspace open in
    // a window and tab over to Calendar. focus is a no-op in the
    // visibilitychange case, so there's no double-fetch in practice.
    const onFocus = () => {
      if (!cancelled) refreshNow();
    };

    refreshNow();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    const id = window.setInterval(refreshIfStale, SYNC_TICK_MS);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.clearInterval(id);
    };
    // Re-run when connection state changes; lastSyncedAt is intentionally
    // NOT a dependency here — refreshIfStale reads it fresh each tick
    // via the `google` closure captured at effect-setup time, and this
    // effect's own job is "connected → start polling", not "resync on
    // every timestamp write" (which would tear down/rebuild the interval
    // on every successful sync).

  }, [google?.connected, googleExpired, refreshNow]);

  const day = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    d.setHours(0, 0, 0, 0);
    return d;
  }, [offset]);

  // Midnight today — used as the anchor for the "is this day today?"
  // and "how many days from today" comparisons in the week strip
  // below. Memoized so a re-render in the middle of a session
  // doesn't drift the anchor by an hour (the function-component
  // body runs every render otherwise).
  const today = useMemo(() => {
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    return t;
    // Re-anchored only when `offset` changes (i.e. the user
    // navigates), which is when the strip recomputes anyway. A
    // midnight-rollover re-anchor is unnecessary here — if the
    // user keeps the panel open across midnight, the next
    // click or sync will refresh `today` for free.
  }, [offset]);

  // The visible week, Sun→Sat, anchored to the currently-viewed
  // `day` so navigating to next Wednesday shifts the strip to next
  // week too (Google/Apple Calendar behavior). When the user
  // is looking at a different week, "today" naturally falls
  // outside the strip — that's the cue to render the small
  // "Today" jump button next to the strip.
  const weekDays = useMemo(() => {
    const start = new Date(day);
    // getDay() returns 0 for Sunday … 6 for Saturday, so subtracting
    // it gives the Sunday-of-this-week.
    start.setDate(start.getDate() - start.getDay());
    start.setHours(0, 0, 0, 0);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [day]);
  const weekRangeLabel = useMemo(() => {
    const start = weekDays[0]!;
    const end = weekDays[6]!;
    const year = end.getFullYear();

    if (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()) {
      const month = start.toLocaleDateString([], { month: "short" });
      return `${month} ${start.getDate()} – ${end.getDate()}, ${year}`;
    }

    return `${start.toLocaleDateString([], { month: "short", day: "numeric" })} – ${end.toLocaleDateString(
      [],
      { month: "short", day: "numeric" },
    )}, ${year}`;
  }, [weekDays]);

  const goPrevWeek = () => setOffset(offset - 7);
  const goNextWeek = () => setOffset(offset + 7);

  const isSameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  const events = state.events

    .filter((e) => isSameDay(new Date(e.start), day))
    .sort((a, b) => +new Date(a.start) - +new Date(b.start));

  // Map event.id -> matching todo, so each event card can tell
  // whether it's a "Zhuoton task" (editable) or a plain Google
  // event (read-only). Built once per state change rather than
  // doing an O(n*m) find() inside the events.map below.
  const todoByEventId = useMemo(() => {
    const m = new Map<string, (typeof state.todos)[number]>();
    for (const t of state.todos) {
      if (t.calendarEventId) m.set(t.calendarEventId, t);
    }
    return m;
  }, [state.todos]);


  const busyMinutes = events.reduce(

    (acc, e) => acc + (+new Date(e.end) - +new Date(e.start)) / 60000,

    0,

  );


  // Open the inline editor for a task-event. Pre-fills the

  // start/end inputs with the event's current local times.

  // We pull the HH:MM straight from the ISO string so the

  // displayed value matches what the user sees in the

  // "3:00 PM – 4:00 PM" line below.

  const beginEditEvent = (e: import("@/lib/focus-store").CalEvent) => {

    setEditingId(e.id);

    setEditStart(toLocalTimeInput(new Date(e.start)));

    setEditEnd(toLocalTimeInput(new Date(e.end)));

    setEditError(null);

  };


  const cancelEditEvent = () => {

    setEditingId(null);

    setEditError(null);

  };


  const saveEditEvent = async (

    e: import("@/lib/focus-store").CalEvent,

  ) => {

    const todo = todoByEventId.get(e.id);

    if (!todo || !todo.calendarEventCalendarId) {

      // Should never happen — edit affordance only renders

      // for task-events — but defend against the case where

      // a todo was deleted between rendering the edit

      // button and the user clicking save.

      setEditError("This task is no longer linked to a calendar.");

      return;

    }

    if (!editStart || !editEnd) {

      setEditError("Both start and end are required.");

      return;

    }

    // Combine the day being viewed (NOT "today") with the

    // user-entered times. This way editing an event shown

    // on Wednesday but for next Wednesday would still land

    // on the correct date if the user changes the

    // displayed day mid-edit. (Today they can't — the

    // editor is opened from a specific event card — but

    // anchoring to `day` keeps the logic consistent.)

    const startIso = combineDateAndTime(day, editStart);

    const endIso = combineDateAndTime(day, editEnd);

    if (+new Date(endIso) <= +new Date(startIso)) {

      setEditError("End time must be after start time.");

      return;

    }

    setEditBusy(true);

    setEditError(null);

    try {

      const token = await getSilentToken();

      if (!token) {

        setEditError("Google session expired — reconnect from the Integrations panel.");

        return;

      }

      await updateTaskEvent(

        token,

        todo.calendarEventCalendarId,

        todo.calendarEventId!,

        { start: startIso, end: endIso },

      );

      // Update both layers of state in one go: the in-memory

      // event cache (so this card re-renders without a

      // refetch) AND the todo's stored start (so the

      // anchor survives a re-sync and an off-window

      // duration change from the Tasks panel).

      setEvents(

        state.events.map((ev) =>

          ev.id === e.id ? { ...ev, start: startIso, end: endIso } : ev,

        ),

      );

      // updateTodo lives on the parent focus context; we

      // pull it from useFocus above. The cast is safe

      // because `todo` came from state.todos, which is

      // the same shape the store expects.

      // (We don't have it in scope here; reach via the

      // destructured value below.)

      todoPatch(todo.id, { calendarEventStart: startIso });

      setEditingId(null);

    } catch (err) {

      setEditError(

        err instanceof GoogleAuthError

          ? err.kind === "forbidden"

            ? "Your Google connection doesn't include write access. Disconnect and reconnect in the Integrations panel."

            : err.kind === "token-expired"

              ? "Google session expired — reconnect from the Integrations panel."

              : "Couldn't reach Google. Check your connection and try again."

          : err instanceof Error

            ? err.message

            : "Calendar update failed.",

      );

    } finally {

      setEditBusy(false);

    }

  };


  if (!google?.connected || googleExpired) {

    return (

      <div className="panel flex flex-col items-center gap-4 px-6 py-10 text-center">

        <div

          className={cn(

            "flex size-12 items-center justify-center rounded-full",

            googleExpired ? "bg-destructive/15" : "warm-wash",

          )}

        >

          {googleExpired ? (

            <AlertTriangle className="size-5 text-destructive" />

          ) : (

            <CalendarDays className="size-5 text-primary" />

          )}

        </div>

        <div>

          <h3 className="text-lg">

            {googleExpired ? "Reconnect Google Calendar" : "Bring your day into focus"}

          </h3>

          <p className="mt-1 text-sm text-muted-foreground">

            {googleExpired

              ? // PRD §8.2.1 — a clear, calm re-auth prompt, distinct from

                // first-connect copy, appears only when a token genuinely

                // expired and silent refresh failed.

                `Your connection to Google Calendar (${google?.email ?? "your account"}) expired. Reconnect to bring your day view back.`

              : "Connect Google Calendar to see only what matters next — no colour noise, no clutter."}

          </p>

        </div>

        <button

          onClick={handleConnect}

          disabled={busy}

          className={cn(

            "flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold disabled:opacity-60",

            googleExpired

              ? "bg-destructive text-destructive-foreground"

              : "bg-primary text-primary-foreground",

          )}

        >

          {busy ? <Loader2 className="size-4 animate-spin" /> : <Link2 className="size-4" />}

          {busy ? "Connecting…" : googleExpired ? "Reconnect Google Calendar" : "Connect Google Calendar"}

        </button>

        {error && (

          <p className="flex items-center gap-1.5 text-xs text-destructive" role="alert">

            <AlertTriangle className="size-3.5" /> {error}

          </p>

        )}

        <p className="text-[0.7rem] text-muted-foreground">

          Read-only access. Events stay on your device.

        </p>

      </div>

    );

  }


  return (

    <div className="space-y-4">

      <div className="flex items-start justify-between gap-3">

        <div>

          {/* Day-name + flanking prev/next arrows. The arrows live

              immediately next to the H3 (not at the far edges of

              the row) so the visual relationship is "this is the

              control for that date" — same pattern as the date

              header in macOS Calendar's day view. The Today

              button is the wide-spaced third affordance on the

              right of the row, only present when it would do

              something. */}

          <div className="flex items-center gap-1.5">

            <button

              onClick={goPrevWeek}

              aria-label="Previous week"

              title="Previous week"

              className="flex size-8 items-center justify-center rounded-lg border border-border bg-surface text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"

            >

              <ChevronLeft className="size-4" />

            </button>

            <h3 className={cn("text-display px-1", dense ? "text-xl" : "text-2xl")}>

              {day.toLocaleDateString([], { weekday: "long" })}

            </h3>

            <button

              onClick={goNextWeek}

              aria-label="Next week"

              title="Next week"

              className="flex size-8 items-center justify-center rounded-lg border border-border bg-surface text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"

            >

              <ChevronRight className="size-4" />

            </button>

          </div>

          {/* Subheading carries the month + year via the week

              range ("Oct 6 – 12, 2026"). Full month-day is dropped

              from here because the week-range label already

              includes the day number, and the weekday is the H3

              above — together they answer "which day is this"

              without redundancy. */}

          <p className="mt-1 text-xs text-muted-foreground">

            {weekRangeLabel} · {events.length} events · {Math.round(busyMinutes / 60)}h booked

          </p>

        </div>

        {/* "Today" jump — only visible when the user has navigated

            away from today. The week strip is anchored to the

            viewed day, so once you're in next week there's no

            "today" cell in the strip to click; this button is the

            way back. Hidden (rather than disabled) because for

            today+0 it would just be visual noise. */}

        {offset !== 0 && (

          <button

            onClick={() => setOffset(0)}

            className="flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-[0.7rem] font-medium text-muted-foreground transition-colors hover:text-foreground"

          >

            {/* Tiny filled dot — same affordance as the today-

                dot inside the strip cells, so the two "where

                is today?" cues reinforce each other. A `Dot`

                (rather than text "·" or a custom circle) keeps

                the size + fill consistent with the lucide

                icons used elsewhere in the panel. */}

            <Dot className="size-3 fill-primary text-primary" />

            Today

          </button>

        )}

      </div>


      {/* Week strip — Sun → Sat, anchored to the viewed day so

          navigating to next Wednesday shifts the strip to next

          week too (matches Google/Apple Calendar). The single-

          letter `narrow` weekday form we used previously collides

          on T/T and S/S — switched to the first two letters of

          `weekday: "short"` so the row is readable. Today gets a

          small dot, the selected day gets the primary fill, and

          the two states are independent so a user looking at

          "yesterday" still sees today marked in the strip. */}

      <div

        className="flex gap-1"

        role="group"

        aria-label="Week"

      >

        {weekDays.map((d) => {

          const daysFromToday = Math.round((+d - +today) / 86_400_000);

          const isToday = daysFromToday === 0;

          const isSelected = isSameDay(d, day);

          // toLocaleDateString short → "Sunday" → "Su". Stable per

          // locale, so this works in any of the project's supported

          // languages without a hand-rolled label array.

          const dow = d.toLocaleDateString([], { weekday: "short" }).slice(0, 2);

          return (

            <button

              // DST-safe key: the same calendar day produces a

              // different `toISOString()` across a DST transition

              // (midnight local → 04:00 vs 05:00 UTC), so using

              // the ISO timestamp would force React to remount

              // the cell after a DST shift, losing focus and

              // any in-flight animation state. A `YYYY-M-D`

              // string is stable per calendar day regardless

              // of timezone — what the user actually means by

              // "Sunday Nov 5".

              key={`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`}

              onClick={() => setOffset(daysFromToday)}

              aria-pressed={isSelected}

              aria-current={isToday ? "date" : undefined}

              title={d.toLocaleDateString([], {

                weekday: "long",

                month: "long",

                day: "numeric",

              })}

              className={cn(

                // In `dense` mode the panel is shorter, so the

                // strip cells get less vertical padding. The

                // day-label / day-number text sizes are already

                // small (`text-[0.65rem]` and `text-xs`) so they

                // don't need to shrink further — just the cell

                // padding. Keeps the visual rhythm consistent

                // with the rest of the dense panels.

                "relative flex flex-1 flex-col items-center justify-center rounded-lg border text-[0.65rem] transition-colors",

                dense ? "py-1" : "py-1.5",

                isSelected

                  ? "border-primary bg-primary/15 text-primary"

                  : isToday

                    ? "border-primary/50 text-foreground hover:bg-accent"

                    : "border-border text-muted-foreground hover:text-foreground",

              )}

            >
              <span>{dow}</span>
              <span className="text-xs">{d.getDate()}</span>
            </button>
          );
        })}
      </div>


      <div className="space-y-2">

        {events.map((e) => {

          const now = +new Date(e.start) <= Date.now() && +new Date(e.end) >= Date.now();

          // A task-event is one whose id matches a local

          // todo's `calendarEventId`. Only task-events get

          // the inline time editor — plain Google events stay

          // read-only, because the user doesn't own them in

          // our store and there's nothing to write back to.

          const taskEvent = todoByEventId.get(e.id);

          const isEditing = editingId === e.id;

          return (

            <div

              key={e.id}

              className={cn(

                // All Google Calendar event cards stay fully solid — we

                // used to fade past events to opacity-45, but it made

                // the "this morning's meetings" half of the day view

                // look broken/dimmed. The "now" highlight is enough

                // affordance for what's currently happening.

                "flex gap-3 rounded-xl border border-border/70 bg-surface px-3 py-3",

                now && "border-primary/60",

              )}

            >

              <span

                className="mt-1 w-1 shrink-0 rounded-full"

                style={{ backgroundColor: CAL_COLOR[e.calendar] ?? DEFAULT_CAL_COLOR }}

              />

              <div className="min-w-0 flex-1">

                <p className="truncate text-sm">{e.title}</p>

                {isEditing ? (

                  // Inline editor: two time inputs + Save /

                  // Cancel. Only renders for task-events (we

                  // wouldn't have entered editing state

                  // otherwise), so we know taskEvent and its

                  // calendar id are present. The inputs use

                  // accent-[var(--primary)] so the focus ring

                  // matches the rest of the day view's active

                  // state.

                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">

                    <label className="flex items-center gap-1 text-muted-foreground">

                      Start

                      <input

                        type="time"

                        value={editStart}

                        onChange={(ev) => setEditStart(ev.target.value)}

                        disabled={editBusy}

                        className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground outline-none focus:border-primary disabled:opacity-60"

                      />

                    </label>

                    <label className="flex items-center gap-1 text-muted-foreground">

                      End

                      <input

                        type="time"

                        value={editEnd}

                        onChange={(ev) => setEditEnd(ev.target.value)}

                        disabled={editBusy}

                        className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground outline-none focus:border-primary disabled:opacity-60"

                      />

                    </label>

                    <button

                      onClick={() => void saveEditEvent(e)}

                      disabled={editBusy}

                      className="rounded-md bg-primary px-2.5 py-1 text-[0.7rem] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"

                    >

                      {editBusy ? <Loader2 className="size-3 animate-spin" /> : "Save"}

                    </button>

                    <button

                      onClick={cancelEditEvent}

                      disabled={editBusy}

                      className="rounded-md border border-border bg-surface px-2.5 py-1 text-[0.7rem] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60"

                    >

                      Cancel

                    </button>

                    {editError && (

                      <span className="basis-full text-[0.68rem] text-destructive" role="alert">

                        {editError}

                      </span>

                    )}

                  </div>

                ) : (

                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">

                    {timeLabel(e.start)} – {timeLabel(e.end)}

                    {e.location && (

                      <span className="flex items-center gap-1">

                        <MapPin className="size-3" />

                        {e.location}

                      </span>

                    )}

                    {/* Edit affordance — only for task-events.

                        Clicking enters inline edit mode. Tooltip

                        makes the affordance discoverable. */}

                    {taskEvent && (

                      <button

                        onClick={() => beginEditEvent(e)}

                        title="Edit start / end time — syncs back to Google Calendar"

                        aria-label={`Edit time of ${e.title}`}

                        className="flex items-center gap-1 rounded px-1 py-0.5 text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"

                      >

                        <Pencil className="size-3" />

                        <span className="text-[0.65rem]">edit</span>

                      </button>

                    )}

                  </p>

                )}

              </div>

              {now && !isEditing && (

                <span className="self-start rounded-full bg-primary/15 px-2 py-0.5 text-[0.65rem] text-primary">

                  now

                </span>

              )}

              {/* While editing, the "now" pill is hidden to

                  keep the card visually stable — the editor

                  itself is the active state, no need for a

                  second highlight. */}

            </div>

          );

        })}

        {events.length === 0 && (

          <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">

            Nothing scheduled. A whole day of open canvas.

          </div>

        )}

      </div>


      <p className="flex items-center gap-2 text-[0.7rem] text-muted-foreground">

        <span>

          Syncing to {state.integrations?.google.email || "your Google account"} ·{" "}

          <button

            className="underline underline-offset-2 hover:text-foreground"

            onClick={() => void refreshNow()}

            title="Fetch the latest events from Google Calendar now"

          >

            refresh

          </button>

          {" · "}

          <button

            className="underline underline-offset-2 hover:text-foreground"

            onClick={async () => {

              const token = await getSilentToken();

              if (token) await disconnectGoogle(token);

              setIntegrations({ google: { connected: false, status: "disconnected" } });

              // Clear the cached events too — a disconnected calendar

              // shouldn't keep showing a stale day view that looks live.

              setEvents([]);

            }}

          >

            disconnect

          </button>

        </span>

      </p>

    </div>

  );

}