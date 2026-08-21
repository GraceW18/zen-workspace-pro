import { useRef, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Plus,
  ShieldCheck,
  ShieldOff,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";

// ── Presets ───────────────────────────────────────────────────────────────────
const PRESET_GROUPS = [
  {
    label: "Social",
    sites: [
      "twitter.com",
      "x.com",
      "instagram.com",
      "facebook.com",
      "tiktok.com",
      "reddit.com",
      "snapchat.com",
      "linkedin.com",
      "threads.net",
      "pinterest.com",
    ],
  },
  {
    label: "Video",
    sites: [
      "youtube.com",
      "twitch.tv",
      "netflix.com",
      "hulu.com",
      "disneyplus.com",
      "primevideo.com",
      "dailymotion.com",
    ],
  },
  {
    label: "News",
    sites: [
      "cnn.com",
      "bbc.com",
      "nytimes.com",
      "theguardian.com",
      "buzzfeed.com",
      "huffpost.com",
      "msn.com",
    ],
  },
];

// ── Helpers ───────────────────────────────────────────────────────────────────
function cleanHost(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "")
    .replace(/\?.*$/, "");
}

function parseHostList(raw: string): string[] {
  return raw
    .split(/[\n,\s]+/)
    .map(cleanHost)
    .filter((h) => h.length > 1 && h.includes("."));
}

// ── Component ─────────────────────────────────────────────────────────────────
export function BlockPanel() {
  const { state, addBlocked, toggleBlocked, setStrict, removeBlocked, setSettings } =
    useFocus();

  // Single-add input
  const [host, setHost] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Bulk-paste modal
  const [showPaste, setShowPaste] = useState(false);
  const [pasteText, setPasteText] = useState("");

  // Presets panel
  const [showPresets, setShowPresets] = useState(false);

  const activeCount = state.blocked.filter((b) => b.enabled).length;
  const shieldOn = activeCount > 0;

  // Add a single host with basic validation
  const submitSingle = () => {
    const cleaned = cleanHost(host);
    if (!cleaned) return;
    if (!cleaned.includes(".")) {
      setInputError("Enter a full domain — e.g. instagram.com");
      return;
    }
    const already = state.blocked.some((b) => b.host === cleaned);
    if (already) {
      setInputError(`${cleaned} is already on your list`);
      return;
    }
    setInputError(null);
    addBlocked(cleaned);
    setHost("");
    inputRef.current?.focus();
  };

  // Bulk add from paste textarea
  const submitBulk = () => {
    const hosts = parseHostList(pasteText);
    const existing = new Set(state.blocked.map((b) => b.host));
    const fresh = [...new Set(hosts)].filter((h) => !existing.has(h));
    fresh.forEach((h) => addBlocked(h));
    setPasteText("");
    setShowPaste(false);
  };

  // Add a preset site
  const addPreset = (site: string) => {
    if (!state.blocked.some((b) => b.host === site)) {
      addBlocked(site);
    }
  };

  return (
    <div className="space-y-4">
      {/* ── Status card ─────────────────────────────────────────────────── */}
      <div className="panel flex items-center gap-3 p-3">
        {shieldOn ? (
          <ShieldCheck className="size-4 shrink-0 text-primary" />
        ) : (
          <ShieldOff className="size-4 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm">
            Shield is{" "}
            <span className={shieldOn ? "text-primary" : "text-muted-foreground"}>
              {shieldOn ? "armed" : "off"}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">
            {activeCount === 0
              ? "No sites blocked yet"
              : `${activeCount} site${activeCount === 1 ? "" : "s"} blocked${
                  state.settings.blockDuringFocusOnly ? " during focus rounds" : " at all times"
                }`}
          </p>
        </div>
        <button
          onClick={() =>
            setSettings({ blockDuringFocusOnly: !state.settings.blockDuringFocusOnly })
          }
          className={cn(
            "rounded-full border px-3 py-1.5 text-xs transition-colors",
            state.settings.blockDuringFocusOnly
              ? "border-border text-muted-foreground hover:text-foreground"
              : "border-primary/50 bg-primary/10 text-primary",
          )}
          title={
            state.settings.blockDuringFocusOnly
              ? "Blocking only during focus rounds — click to block always"
              : "Blocking at all times — click to limit to focus rounds"
          }
        >
          {state.settings.blockDuringFocusOnly ? "Focus only" : "Always on"}
        </button>
      </div>

      {/* ── Add input row ────────────────────────────────────────────────── */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            value={host}
            onChange={(e) => {
              setHost(e.target.value);
              setInputError(null);
            }}
            onKeyDown={(e) => e.key === "Enter" && submitSingle()}
            placeholder="add a domain — e.g. instagram.com"
            className={cn(
              "min-w-0 flex-1 rounded-lg border bg-surface px-3 py-2 text-sm outline-none transition-colors focus:border-primary",
              inputError ? "border-destructive" : "border-border",
            )}
          />
          <button
            onClick={submitSingle}
            className="rounded-lg bg-primary p-2 text-primary-foreground transition-transform hover:scale-105"
            aria-label="Add blocked site"
          >
            <Plus className="size-4" />
          </button>
        </div>
        {inputError && (
          <p className="flex items-center gap-1.5 text-xs text-destructive" role="alert">
            <AlertCircle className="size-3.5 shrink-0" />
            {inputError}
          </p>
        )}
      </div>

      {/* ── Action row: paste + presets ──────────────────────────────────── */}
      <div className="flex gap-2">
        <button
          onClick={() => setShowPaste((v) => !v)}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-border py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <ClipboardPaste className="size-3.5" />
          Paste a list
        </button>
        <button
          onClick={() => setShowPresets((v) => !v)}
          className={cn(
            "flex flex-1 items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs transition-colors",
            showPresets
              ? "border-primary/50 bg-primary/10 text-primary"
              : "border-border text-muted-foreground hover:text-foreground",
          )}
        >
          <Zap className="size-3.5" />
          Presets
          {showPresets ? (
            <ChevronUp className="size-3 opacity-60" />
          ) : (
            <ChevronDown className="size-3 opacity-60" />
          )}
        </button>
      </div>

      {/* ── Paste modal ──────────────────────────────────────────────────── */}
      {showPaste && (
        <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium">Paste domains — one per line, comma, or space</p>
            <button onClick={() => setShowPaste(false)} className="text-muted-foreground hover:text-foreground">
              <X className="size-3.5" />
            </button>
          </div>
          <textarea
            autoFocus
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={"instagram.com\ntwitter.com\nyoutube.com"}
            rows={4}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-xs outline-none focus:border-primary resize-none font-mono"
          />
          <div className="flex items-center justify-between">
            <p className="text-[0.68rem] text-muted-foreground">
              {parseHostList(pasteText).length > 0
                ? `${parseHostList(pasteText).length} domain${parseHostList(pasteText).length === 1 ? "" : "s"} detected`
                : "Paste URLs, domains, or a mixed list — they'll be cleaned automatically"}
            </p>
            <button
              onClick={submitBulk}
              disabled={parseHostList(pasteText).length === 0}
              className="rounded-full bg-primary px-3 py-1 text-xs text-primary-foreground disabled:opacity-40 transition-opacity"
            >
              Add all
            </button>
          </div>
        </div>
      )}

      {/* ── Presets panel ────────────────────────────────────────────────── */}
      {showPresets && (
        <div className="rounded-lg border border-border bg-surface p-3 space-y-3">
          {PRESET_GROUPS.map((group) => {
            const blockedSet = new Set(state.blocked.map((b) => b.host));
            const allAdded = group.sites.every((s) => blockedSet.has(s));
            return (
              <div key={group.label} className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="text-[0.7rem] font-medium uppercase tracking-wider text-muted-foreground">
                    {group.label}
                  </p>
                  <button
                    onClick={() =>
                      allAdded
                        ? undefined
                        : group.sites.forEach(addPreset)
                    }
                    disabled={allAdded}
                    className="text-[0.68rem] text-primary hover:underline disabled:opacity-40 disabled:no-underline"
                  >
                    {allAdded ? "All added" : "Add all"}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {group.sites.map((site) => {
                    const added = blockedSet.has(site);
                    return (
                      <button
                        key={site}
                        onClick={() => !added && addPreset(site)}
                        disabled={added}
                        className={cn(
                          "rounded-full border px-2.5 py-0.5 text-[0.7rem] transition-colors",
                          added
                            ? "border-primary/40 bg-primary/10 text-primary opacity-60 cursor-default"
                            : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground",
                        )}
                      >
                        {added ? "✓ " : "+ "}
                        {site}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Blocked sites list ───────────────────────────────────────────── */}
      {state.blocked.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <ShieldOff className="size-8 text-muted-foreground/40" />
          <p className="text-sm text-muted-foreground">No sites on your list yet</p>
          <p className="text-xs text-muted-foreground/60">
            Add a domain above or pick from presets to arm the shield.
          </p>
        </div>
      ) : (
        <ul className="space-y-1.5">
          {state.blocked.map((b) => (
            <li
              key={b.id}
              className={cn(
                "group flex items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors",
                b.enabled
                  ? "border-border/70 bg-surface"
                  : "border-border/40 bg-surface/50",
              )}
            >
              {/* Enable toggle */}
              <button
                onClick={() => toggleBlocked(b.id)}
                className={cn(
                  "relative h-5 w-9 shrink-0 rounded-full transition-colors",
                  b.enabled ? "bg-primary" : "bg-foreground/20",
                )}
                aria-label={`${b.enabled ? "Disable" : "Enable"} ${b.host}`}
                title={b.enabled ? "Click to disable" : "Click to enable"}
              >
                <span
                  className={cn(
                    "absolute inset-y-0.5 size-4 rounded-full bg-background shadow-sm transition-all duration-200",
                    b.enabled ? "right-0.5" : "left-0.5",
                  )}
                />
              </button>

              {/* Hostname */}
              <span
                className={cn(
                  "flex-1 truncate text-sm",
                  !b.enabled && "text-muted-foreground line-through decoration-muted-foreground/40",
                )}
                title={b.host}
              >
                {b.host}
              </span>

              {/* Strict / soft toggle */}
              <button
                onClick={() => setStrict(b.id, !b.strict)}
                className={cn(
                  "shrink-0 rounded-full border px-2 py-0.5 text-[0.65rem] transition-colors",
                  b.strict
                    ? "border-clay/60 bg-clay/15 text-clay"
                    : "border-border text-muted-foreground hover:border-border hover:text-foreground",
                )}
                title={
                  b.strict
                    ? "Strict: cannot be bypassed until round ends — click to soften"
                    : "Soft: 20-second delay before bypass — click to make strict"
                }
              >
                {b.strict ? "strict" : "soft"}
              </button>

              {/* Remove */}
              <button
                onClick={() => removeBlocked(b.id)}
                className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
                aria-label={`Remove ${b.host}`}
              >
                <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* ── Legend ───────────────────────────────────────────────────────── */}
      <p className="text-[0.7rem] leading-relaxed text-muted-foreground">
        <strong className="text-foreground/60">Soft</strong> — breathing interstitial with a
        20-second countdown before you can dismiss.{" "}
        <strong className="text-foreground/60">Strict</strong> — no bypass until the round ends.
        Both block subdomains automatically.
      </p>
    </div>
  );
}
