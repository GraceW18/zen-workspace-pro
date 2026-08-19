import { useMemo, useState } from "react";
import { Archive, ArchiveRestore, CalendarPlus, Check, ChevronDown, ChevronRight, Loader2, Plus, Tag, Trash2, X } from "lucide-react";
import { archivedTagsOrdered, liveTags, useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import { InlineNumber } from "@/components/ui/inline-number.tsx";
import { syncTasksToGoogleCalendar, listCalendars, getSilentToken, GoogleAuthError, updateTaskEvent } from "@/lib/google-calendar";

const SOURCE_LABEL: Record<string, string> = {
  anytype: "Anytype",
  notion: "Notion",
  local: "Local",
};

export function TasksPanel({ dense = false }: { dense?: boolean }) {
  const {
    state,
    addTodo,
    toggleTodo,
    removeTodo,
    updateTodo,
    setActiveTaskId,
    setEvents,
    archiveTodo,
    restoreTodo,
    archiveTag,
    restoreTag,
  } = useFocus();
  const [title, setTitle] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [estimate, setEstimate] = useState(1);
  const [filter, setFilter] = useState<string | null>(null);
  // The two "archive" disclosures default to collapsed so the
  // main view stays clean. They remember their state for the
  // session but not across reloads — that's fine, the data is
  // what matters.
  const [showArchivedTags, setShowArchivedTags] = useState(false);
  const [showArchivedTasks, setShowArchivedTasks] = useState(false);
  // Google Calendar sync state. `syncBusy` is the in-flight
  // flag for the "Sync to Google Calendar" button; `syncError`
  // surfaces any failure to the user inline (never as an
  // unhandled rejection). `targetCalendar` is whichever
  // calendar the user picked to push events to, defaulting to
  // "primary" so a fresh connection with no prior selection
  // still works without an extra click.
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [calendars, setCalendars] = useState<{ id: string; label: string }[]>([]);
  const [targetCalendar, setTargetCalendar] = useState<string>("primary");
  const googleConnected = state.integrations?.google?.connected === true;

  // `liveTags` is the active filter row: everything EXCEPT the
  // tags the user has archived. `allTags` is the full universe,
  // used below to render the "archived" disclosure even when no
  // active tasks carry the tag (still useful — the user just
  // hid it last week and might want to bring it back).
  const tags = useMemo(
    () => liveTags(state.todos, state.archivedTags),
    [state.todos, state.archivedTags],
  );
  const archivedTagList = useMemo(
    () => archivedTagsOrdered(state.archivedTags),
    [state.archivedTags],
  );

  // The active (non-archived) task universe, then the optional
  // tag filter on top. We split it into open / done / archived
  // *after* filtering so an archived task is never accidentally
  // shown via a tag that hasn't been archived yet — if a task is
  // archived, it's archived, period.
  const filteredActive = filter
    ? state.todos.filter((t) => t.tags.includes(filter))
    : state.todos;
  const open = filteredActive.filter((t) => !t.archivedAt && !t.done);
  const done = filteredActive.filter((t) => !t.archivedAt && t.done);
  const archived = useMemo(
    () =>
      state.todos
        .filter((t) => t.archivedAt !== null)
        // Newest archive first — the one the user is most likely
        // to want to "oops-restore" sits at the top.
        .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "")),
    [state.todos],
  );
  // What the sync button actually pushes: every OPEN task gets
  // an event; done/archived ones are skipped. The user can
  // re-open or un-archive a task and then sync again.
  const syncableTasks = open;

  const submit = () => {
    const t = title.trim();
    if (!t) return;
    addTodo(
      t,
      tagInput
        .split(",")
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean),
      Math.max(1, estimate),
    );
    setTitle("");
    setTagInput("");
    setEstimate(1);
  };

  // When the user retunes the focus-minutes value of a task
  // that's already on Google Calendar, also update the
  // matching event so the calendar reflects the new total
  // duration. Best-effort: if the calendar call fails
  // (offline, scope missing, event outside the cached
  // window, etc.) we surface a non-blocking error and
  // leave the local save as the source of truth. The
  // user can re-sync later to catch the calendar up.
  const propagateDurationToCalendar = async (
    taskId: string,
    newFocusMinutes: number,
  ) => {
    const task = state.todos.find((t) => t.id === taskId);
    if (!task || !task.calendarEventId || !task.calendarEventCalendarId) {
      // Not synced to the calendar — nothing to propagate.
      return;
    }
    // The anchor (start time) lives on the todo itself so
    // this works even when the event has scrolled out of
    // the Calendar panel's 7-day cache window. We fall back
    // to looking it up in state.events as a safety net, in
    // case the todo's stored start is missing for an
    // older record.
    const startIso =
      task.calendarEventStart ??
      state.events.find((e) => e.id === task.calendarEventId)?.start;
    if (!startIso) {
      // No anchor known — can't compute the new end. The
      // local save still landed; the calendar will be
      // resynced on the user's next "Sync to Google
      // Calendar" click.
      return;
    }
    const newEnd = new Date(
      new Date(startIso).getTime() +
        Math.max(5, task.estimate * newFocusMinutes) * 60_000,
    ).toISOString();
    try {
      const token = await getSilentToken();
      if (!token) return;
      await updateTaskEvent(
        token,
        task.calendarEventCalendarId,
        task.calendarEventId,
        { end: newEnd },
      );
      // Mirror the new end into the in-memory event cache
      // so the Calendar panel re-renders without a
      // refetch. We only touch events that match by id —
      // other events in the cache are unrelated.
      // (Done via setEvents on the next line.)
      setEvents(
        state.events.map((e) =>
          e.id === task.calendarEventId ? { ...e, end: newEnd } : e,
        ),
      );
    } catch (e) {
      // Mirror the same error-shape the Sync button uses
      // so the message style is consistent. We don't
      // re-throw — the local save already happened and
      // the user's typing is the priority.
      const msg =
        e instanceof GoogleAuthError
          ? e.kind === "token-expired"
            ? "Google session expired — reconnect from the Integrations panel."
            : e.kind === "forbidden"
              ? "Calendar write failed: your Google connection needs the write scope. Reconnect from the Integrations panel."
              : e.kind === "no-identity-api"
                ? "Calendar update needs the installed extension."
                : "Couldn't reach Google to update the calendar event."
          : "Calendar update failed — your local save is intact.";
      setSyncError(msg);
    }
  };
  const ensureCalendarList = async () => {
    if (calendars.length > 0) return;
    const token = await getSilentToken().catch(() => null);
    if (!token) return;
    try {
      const list = await listCalendars(token);
      // listCalendars returns a wider type than the picker
      // needs; narrow to the two fields the <select> uses.
      const slim = list.map((c) => ({ id: c.id, label: c.summary }));
      setCalendars(slim);
      // If the user hasn't picked yet, default to primary if
      // it's in the list, otherwise the first calendar.
      if (targetCalendar === "primary" && !slim.some((c) => c.id === "primary")) {
        setTargetCalendar(slim[0]?.id ?? "primary");
      }
    } catch {
      // Best-effort — picker will just show "primary" only.
    }
  };

  const handleSync = async () => {
    if (syncableTasks.length === 0) return;
    setSyncBusy(true);
    setSyncError(null);
    setSyncResult(null);
    try {
      const token = await getSilentToken();
      if (!token) {
        setSyncError("Connect Google Calendar in the Integrations panel first.");
        return;
      }
      const results = await syncTasksToGoogleCalendar(
        token,
        targetCalendar,
        syncableTasks.map((t) => ({
          id: t.id,
          title: t.title,
          totalMinutes: Math.max(5, t.estimate * t.focusMinutesAtCreation),
          ...(t.calendarEventId ? { existingEventId: t.calendarEventId } : {}),
          ...(t.calendarEventCalendarId
            ? { existingCalendarId: t.calendarEventCalendarId }
            : {}),
          // If we already have a start time on the todo
          // (from a previous sync, possibly with a
          // user-customized time via the Calendar panel),
          // pass it through so the re-sync PATCHes the
          // event at the same anchor instead of resetting
          // to "next round hour".
          ...(t.calendarEventStart ? { start: t.calendarEventStart } : {}),
        })),
      );
      // Stamp the new event id + calendar id + start time
      // back onto each todo so the next sync (or any
      // off-window update) can find the event's anchor
      // without having to re-fetch it.
      results.forEach((r) => {
        updateTodo(r.taskId, {
          calendarEventId: r.eventId,
          calendarEventCalendarId: r.calendarId,
          calendarEventStart: r.start,
        });
      });
      const created = results.filter((r) => r.kind === "created").length;
      const updated = results.length - created;
      setSyncResult(
        `${created} created, ${updated} updated on Google Calendar.`,
      );
    } catch (e) {
      // 403 = token has no calendar.events scope (the user
      // connected before we added the scope). Tell them to
      // reconnect, which forces a fresh consent with the
      // new scope. Other errors fall back to a generic
      // message — they almost always mean a transient
      // network blip on the user's side.
      const msg = e instanceof GoogleAuthError
        ? e.kind === "token-expired"
          ? "Google session expired — reconnect from the Integrations panel."
          : e.kind === "forbidden"
            // 403 with a still-valid token = the cached grant
            // is missing calendar.events. The fix is always
            // the same: re-consent. Surface it directly so the
            // user doesn't think it's a network blip.
            ? "Your Google connection doesn't include write access. Disconnect and reconnect in the Integrations panel to grant it."
            : e.kind === "no-identity-api"
              ? "Google sign-in needs the installed extension."
              : "Couldn't reach Google. Check your connection and try again."
        : e instanceof Error
          ? e.message
          : "Sync failed.";
      setSyncError(msg);
    } finally {
      setSyncBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="panel space-y-2 p-3">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder="What needs deep focus?"
          className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        <div className="flex items-center gap-2">
          <input
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            placeholder="tags, comma separated"
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-primary"
          />
          <input
            type="number"
            min={1}
            max={12}
            value={estimate}
            onChange={(e) => setEstimate(Number(e.target.value))}
            className="w-14 rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-primary"
            aria-label="Pomodoro estimate"
          />
          <button
            onClick={submit}
            className="rounded-md bg-primary p-1.5 text-primary-foreground transition-transform hover:scale-105"
            aria-label="Add task"
          >
            <Plus className="size-4" />
          </button>
        </div>
      </div>

      {/* Google Calendar sync row. Only renders when Google is
          connected — otherwise the user has no path to actually
          sync, and an inert button is just visual noise. The
          calendar picker is a native <select> for the same
          reason as the "Working on" dropdown: it's a small,
          infrequent choice, not a primary control. */}
      {googleConnected && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => {
                // Lazy-load the calendar list the first time
                // we open the picker, so we don't fire a
                // network request on every panel mount.
                ensureCalendarList();
                handleSync();
              }}
              disabled={syncBusy || syncableTasks.length === 0}
              className="flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-foreground transition-colors hover:border-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              {syncBusy ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <CalendarPlus className="size-3.5" />
              )}
              {syncBusy
                ? "Syncing…"
                : `Sync ${syncableTasks.length} task${syncableTasks.length === 1 ? "" : "s"} to Google Calendar`}
            </button>
            <select
              value={targetCalendar}
              onChange={(e) => setTargetCalendar(e.target.value)}
              onFocus={ensureCalendarList}
              className="rounded-md border border-border bg-surface px-2 py-1 text-[0.7rem] text-muted-foreground outline-none focus:border-primary"
              aria-label="Target Google Calendar"
            >
              {/* Always show "primary" as the default option so
                  the picker is usable even before the calendar
                  list has loaded. If the actual API list comes
                  back with no "primary" entry (rare — usually
                  means the user is signed into a Workspace
                  account that disabled the primary), the
                  ensureCalendarList() side effect re-points the
                  picker at the first real calendar. */}
              {!calendars.some((c) => c.id === "primary") && (
                <option value="primary">primary</option>
              )}
              {calendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          {syncError && (
            <p className="flex items-center gap-1.5 text-[0.68rem] text-destructive" role="alert">
              <X className="size-3" /> {syncError}
            </p>
          )}
          {syncResult && !syncError && (
            <p className="text-[0.68rem] text-muted-foreground">
              {syncResult}
            </p>
          )}
        </div>
      )}

      {tags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => setFilter(null)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-[0.7rem] transition-colors",
              filter === null
                ? "border-primary bg-primary/15 text-primary"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            All
          </button>
          {tags.map((t) => (
            // The tag chip doubles as the filter selector AND
            // the "archive this tag" affordance — a small ×
            // appears on hover. Matches the existing
            // "trash-on-hover for tasks" pattern so muscle
            // memory transfers.
            <span
              key={t}
              className={cn(
                "group inline-flex items-center rounded-full border transition-colors",
                filter === t
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              <button
                onClick={() => setFilter(t === filter ? null : t)}
                className="flex items-center gap-1 rounded-l-full py-1 pl-2.5 pr-1.5 text-[0.7rem]"
              >
                <Tag className="size-3" />
                {t}
              </button>
              <button
                // Stop propagation so clicking × doesn't also
                // toggle the filter underneath it.
                onClick={(e) => {
                  e.stopPropagation();
                  archiveTag(t);
                  // If the user is currently filtering by
                  // this tag, drop the filter so the row
                  // doesn't suddenly look "broken" (chips
                  // for the filter disappear with no visible
                  // reason).
                  if (filter === t) setFilter(null);
                }}
                aria-label={`Archive tag ${t}`}
                title={`Archive "${t}" — hides it from the filter row`}
                className="rounded-r-full px-1.5 py-1 text-muted-foreground/60 opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Archived tags disclosure. Only renders if at least one
          tag is archived — keeps the main view clean. The list
          itself uses allTags() as a backup source so a tag that
          no current task carries (but the user previously used
          and archived) is still discoverable here for restore. */}
      {archivedTagList.length > 0 && (
        <div className="space-y-1.5">
          <button
            onClick={() => setShowArchivedTags((v) => !v)}
            className="flex items-center gap-1.5 text-[0.68rem] uppercase tracking-[0.2em] text-muted-foreground hover:text-foreground"
          >
            {showArchivedTags ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )}
            Archived tags · {archivedTagList.length}
          </button>
          {showArchivedTags && (
            <div className="flex flex-wrap gap-1.5">
              {archivedTagList.map((t) => (
                <span
                  key={t}
                  className="group inline-flex items-center gap-1 rounded-full border border-dashed border-border bg-surface/50 px-2.5 py-1 text-[0.7rem] text-muted-foreground"
                >
                  <Tag className="size-3" />
                  {t}
                  <button
                    onClick={() => restoreTag(t)}
                    aria-label={`Restore tag ${t}`}
                    title={`Restore "${t}" to the filter row`}
                    className="ml-0.5 rounded-full p-0.5 text-muted-foreground/60 hover:text-primary"
                  >
                    <ArchiveRestore className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <ul className={cn("space-y-1.5", dense && "max-h-[42vh] overflow-y-auto scroll-slim pr-1")}>
        {open.map((t) => (
          <li
            key={t.id}
            className="group flex items-start gap-3 rounded-lg border border-border/70 bg-surface px-3 py-2.5"
          >
            <button
              onClick={() => toggleTodo(t.id)}
              className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border border-border transition-colors hover:border-primary"
              aria-label={`Complete ${t.title}`}
            />
            <div className="min-w-0 flex-1">
              <button
                onClick={() => setActiveTaskId(t.id)}
                className="block w-full truncate text-left text-sm hover:text-primary"
              >
                {t.title}
              </button>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.68rem] text-muted-foreground">
                {/* The estimated-time display. The number is an
                    `InlineNumber` so the user can retune the
                    focus-minutes-at-creation value after the fact
                    (e.g. they created the task when their focus
                    was 25, then bumped their rhythm to 45, and
                    want the row to reflect that). Commit writes
                    through `updateTodo` which persists. The
                    outer span keeps the static "N×" / "m" parts
                    in place; only the number itself is editable. */}
                <span className="inline-flex items-baseline gap-0.5">
                  <span>{t.estimate}×</span>
                  <InlineNumber
                    value={t.focusMinutesAtCreation}
                    min={1}
                    max={240}
                    onCommit={(v) => {
                      // Save locally first so the UI never
                      // lags behind the user's typing — the
                      // calendar PATCH is best-effort and
                      // shouldn't block the local commit on a
                      // slow network. After the local save
                      // we attempt the Google update; if it
                      // fails, we surface a non-blocking
                      // error so the user knows the calendar
                      // didn't follow.
                      updateTodo(t.id, { focusMinutesAtCreation: v });
                      void propagateDurationToCalendar(t.id, v);
                    }}
                    ariaLabel={`Edit focus minutes (currently ${t.focusMinutesAtCreation})`}
                  />
                  <span>m</span>
                </span>
                {t.tags.map((tag) => {
                  // Dim a tag chip if the tag has been
                  // archived — the task still carries the
                  // tag (we don't strip it), but the user
                  // has chosen to stop filtering by it, so
                  // a hint of "this is hidden" helps
                  // disambiguate "why doesn't this filter
                  // work?" moments.
                  const isArchived = state.archivedTags.includes(tag);
                  return (
                    <span
                      key={tag}
                      className={cn(
                        "rounded-full px-1.5 py-0.5",
                        isArchived
                          ? "border border-dashed border-border/60 bg-transparent text-muted-foreground/60 line-through decoration-muted-foreground/40"
                          : "bg-accent",
                      )}
                    >
                      {tag}
                    </span>
                  );
                })}
                {t.source && t.source !== "local" && (
                  <span className="rounded-full border border-primary/40 px-1.5 py-0.5 text-primary">
                    {SOURCE_LABEL[t.source]}
                  </span>
                )}
              </div>
            </div>
            <button
              onClick={() => removeTodo(t.id)}
              className="opacity-0 transition-opacity group-hover:opacity-100"
              aria-label={`Delete ${t.title}`}
            >
              <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
            </button>
          </li>
        ))}
        {open.length === 0 && (
          <li className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
            Nothing queued. What would you like to pour your focus into?
          </li>
        )}
      </ul>

      {done.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[0.7rem] uppercase tracking-[0.2em] text-muted-foreground">
            Done · {done.length}
          </p>
          {done.map((t) => (
            <div
              key={t.id}
              className="group flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-muted-foreground"
            >
              <button
                onClick={() => toggleTodo(t.id)}
                className="flex size-4 shrink-0 items-center justify-center rounded border border-primary bg-primary/20 text-primary"
                aria-label={`Reopen ${t.title}`}
              >
                <Check className="size-3" />
              </button>
              <span className="min-w-0 flex-1 truncate line-through">{t.title}</span>
              <span className="text-[0.68rem] text-muted-foreground/60">
                {t.estimate}×{t.focusMinutesAtCreation}m
              </span>
              {/* Archive affordance for completed tasks.
                  Sits next to the row, hover-revealed, with
                  a tooltip explaining what archive does.
                  This is the "I'm done with this; keep the
                  record but get it out of my face" action
                  — distinct from permanent delete
                  (Trash2) which would also be available
                  in the archived list if desired. */}
              <button
                onClick={() => archiveTodo(t.id)}
                className="opacity-0 transition-opacity group-hover:opacity-100"
                aria-label={`Archive ${t.title}`}
                title="Archive — hides from the active list; you can restore it later"
              >
                <Archive className="size-3.5 text-muted-foreground hover:text-foreground" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Archived tasks disclosure. Same collapsible pattern as
          the archived tags — out of the way by default,
          available when needed. The list shows newest-archived
          first (computed in the `archived` useMemo above). */}
      {archived.length > 0 && (
        <div className="space-y-1.5">
          <button
            onClick={() => setShowArchivedTasks((v) => !v)}
            className="flex items-center gap-1.5 text-[0.7rem] uppercase tracking-[0.2em] text-muted-foreground hover:text-foreground"
          >
            {showArchivedTasks ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )}
            Archived · {archived.length}
          </button>
          {showArchivedTasks && (
            <ul className="space-y-1.5">
              {archived.map((t) => (
                <li
                  key={t.id}
                  className="group flex items-center gap-3 rounded-lg border border-dashed border-border/70 bg-surface/40 px-3 py-2 text-sm text-muted-foreground"
                >
                  <Archive className="size-3.5 shrink-0 text-muted-foreground/60" />
                  <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  <span className="text-[0.68rem] text-muted-foreground/60">
                    {t.estimate}×{t.focusMinutesAtCreation}m
                  </span>
                  <button
                    onClick={() => restoreTodo(t.id)}
                    className="opacity-0 transition-opacity group-hover:opacity-100"
                    aria-label={`Restore ${t.title}`}
                    title="Restore — moves the task back to Done"
                  >
                    <ArchiveRestore className="size-3.5 text-muted-foreground hover:text-primary" />
                  </button>
                  <button
                    onClick={() => removeTodo(t.id)}
                    className="opacity-0 transition-opacity group-hover:opacity-100"
                    aria-label={`Delete ${t.title} permanently`}
                    title="Delete permanently"
                  >
                    <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}