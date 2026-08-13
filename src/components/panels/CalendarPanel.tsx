import { useMemo, useState } from "react";
import { AlertTriangle, CalendarDays, Link2, MapPin } from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

const CAL_COLOR: Record<string, string> = {
  Work: "var(--chart-4)",
  Personal: "var(--sage)",
  Focus: "var(--ochre)",
};

function timeLabel(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function CalendarPanel({ dense = false }: { dense?: boolean }) {
  const { state, setIntegrations } = useFocus();
  const [offset, setOffset] = useState(0);

  const day = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    d.setHours(0, 0, 0, 0);
    return d;
  }, [offset]);

  const events = state.events
    .filter((e) => {
      const s = new Date(e.start);
      return (
        s.getFullYear() === day.getFullYear() &&
        s.getMonth() === day.getMonth() &&
        s.getDate() === day.getDate()
      );
    })
    .sort((a, b) => +new Date(a.start) - +new Date(b.start));

  const busyMinutes = events.reduce(
    (acc, e) => acc + (+new Date(e.end) - +new Date(e.start)) / 60000,
    0,
  );

  const google = state.integrations?.google;
  const googleExpired = google?.status === "expired";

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
          onClick={() =>
            setIntegrations({
              google: { connected: true, status: "connected", email: google?.email ?? "you@studio.com" },
            })
          }
          className={cn(
            "flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold",
            googleExpired
              ? "bg-destructive text-destructive-foreground"
              : "bg-primary text-primary-foreground",
          )}
        >
          <Link2 className="size-4" /> {googleExpired ? "Reconnect Google Calendar" : "Connect Google Calendar"}
        </button>
        <p className="text-[0.7rem] text-muted-foreground">
          Read-only access. Events stay on your device.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className={cn("text-display", dense ? "text-xl" : "text-2xl")}>
            {day.toLocaleDateString([], { weekday: "long" })}
          </h3>
          <p className="text-xs text-muted-foreground">
            {day.toLocaleDateString([], { month: "long", day: "numeric" })} ·{" "}
            {events.length} events · {Math.round(busyMinutes / 60)}h booked
          </p>
        </div>
        <div className="flex gap-1">
          {[-1, 0, 1, 2, 3].map((o) => {
            const d = new Date();
            d.setDate(d.getDate() + o);
            return (
              <button
                key={o}
                onClick={() => setOffset(o)}
                className={cn(
                  "flex size-9 flex-col items-center justify-center rounded-lg border text-[0.65rem] transition-colors",
                  o === offset
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                <span>{d.toLocaleDateString([], { weekday: "narrow" })}</span>
                <span className="text-xs">{d.getDate()}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        {events.map((e) => {
          const past = +new Date(e.end) < Date.now();
          const now = +new Date(e.start) <= Date.now() && +new Date(e.end) >= Date.now();
          return (
            <div
              key={e.id}
              className={cn(
                "flex gap-3 rounded-xl border border-border/70 bg-surface px-3 py-3 transition-opacity",
                past && "opacity-45",
                now && "border-primary/60",
              )}
            >
              <span
                className="mt-1 w-1 shrink-0 rounded-full"
                style={{ backgroundColor: CAL_COLOR[e.calendar] }}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{e.title}</p>
                <p className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                  {timeLabel(e.start)} – {timeLabel(e.end)}
                  {e.location && (
                    <span className="flex items-center gap-1">
                      <MapPin className="size-3" />
                      {e.location}
                    </span>
                  )}
                </p>
              </div>
              {now && (
                <span className="self-start rounded-full bg-primary/15 px-2 py-0.5 text-[0.65rem] text-primary">
                  now
                </span>
              )}
            </div>
          );
        })}
        {events.length === 0 && (
          <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
            Nothing scheduled. A whole day of open canvas.
          </div>
        )}
      </div>

      <p className="text-[0.7rem] text-muted-foreground">
        Synced as {state.integrations?.google.email ?? "unknown"} ·{" "}
        <button
          className="underline underline-offset-2 hover:text-foreground"
          onClick={() => setIntegrations({ google: { connected: false, status: "disconnected" } })}
        >
          disconnect
        </button>
      </p>
    </div>
  );
}