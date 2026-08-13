import { useRef, useState } from "react";
import { ImageUp, Trash2 } from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import dunes from "@/assets/bg-dunes.jpg";
import studio from "@/assets/bg-studio.jpg";
import rain from "@/assets/bg-rain.jpg";

const PRESETS = [
  { id: "dunes", label: "Dunes", src: dunes },
  { id: "studio", label: "Studio", src: studio },
  { id: "rain", label: "Rain", src: rain },
];

// PRD §10.2 — max file size 15MB, enforced client-side before upload with
// a clear inline message if exceeded (not a silent failure). Without this
// check, an oversized data URL reaches writeAppState() and blows the
// chrome.storage.local / localStorage quota there instead (audit §4/§9).
const MAX_BACKGROUND_BYTES = 15 * 1024 * 1024;

export function AmbiencePanel() {
  const { state, setBackground, setSettings } = useFocus();
  const fileRef = useRef<HTMLInputElement>(null);
  const background = state.background ?? null;
  const [uploadError, setUploadError] = useState<string | null>(null);

  const onFile = (file?: File) => {
    if (!file) return;
    setUploadError(null);
    if (file.size > MAX_BACKGROUND_BYTES) {
      setUploadError(
        `"${file.name}" is ${(file.size / (1024 * 1024)).toFixed(1)}MB — backgrounds are capped at 15MB. Try a smaller file.`,
      );
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setUploadError(`Couldn't read "${file.name}". Try a different file.`);
    reader.onload = () => setBackground(String(reader.result));
    reader.readAsDataURL(file);
  };

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-sm">Background</h3>
        <p className="text-xs text-muted-foreground">
          Upload a photo or GIF, or pick a preset. Stored locally on your device.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <button
            onClick={() => setBackground(null)}
            className={cn(
              "flex h-20 items-center justify-center rounded-lg border text-xs",
              background === null
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-surface text-muted-foreground",
            )}
          >
            None
          </button>
          {PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => setBackground(p.src)}
              className={cn(
                "h-20 overflow-hidden rounded-lg border",
                background === p.src ? "border-primary" : "border-border",
              )}
            >
              <img src={p.src} alt={`${p.label} background preset`} className="size-full object-cover" loading="lazy" />
            </button>
          ))}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <button
            onClick={() => fileRef.current?.click()}
            className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
          >
            <ImageUp className="size-3.5" /> Upload photo or GIF
          </button>
          {background && (
            <button
              onClick={() => setBackground(null)}
              className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="size-3.5" /> Clear
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/*,image/gif"
            className="hidden"
            onChange={(e) => onFile(e.target.files?.[0])}
          />
        </div>
        {uploadError && (
          <p className="mt-2 text-xs text-destructive" role="alert">
            {uploadError}
          </p>
        )}
        <label className="mt-4 block text-xs text-muted-foreground">
          Scrim strength · {state.settings.ambientOpacity}%
          <input
            type="range"
            min={0}
            max={95}
            value={state.settings.ambientOpacity}
            onChange={(e) => setSettings({ ambientOpacity: Number(e.target.value) })}
            className="mt-2 w-full accent-[var(--ochre)]"
          />
        </label>
      </div>

      <div className="border-t border-border pt-4">
        <h3 className="text-sm">Pomodoro rhythm</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {(
            [
              ["focusMinutes", "Focus", 5, 90],
              ["shortMinutes", "Short break", 1, 30],
              ["longMinutes", "Long break", 5, 60],
              ["roundsBeforeLong", "Rounds per set", 2, 8],
            ] as const
          ).map(([key, label, min, max]) => (
            <label key={key} className="text-xs text-muted-foreground">
              {label} · <span className="text-foreground">{state.settings[key]}</span>
              <input
                type="range"
                min={min}
                max={max}
                value={state.settings[key]}
                onChange={(e) => setSettings({ [key]: Number(e.target.value) })}
                className="mt-1.5 w-full accent-[var(--ochre)]"
              />
            </label>
          ))}
        </div>
        <div className="mt-3 space-y-2">
          {(
            [
              ["autoStartNext", "Auto-start the next interval"],
              ["soundOn", "Chime at interval end"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setSettings({ [key]: !state.settings[key] })}
              className="flex w-full items-center justify-between rounded-lg border border-border bg-surface px-3 py-2 text-sm"
            >
              {label}
              <span
                className={cn(
                  "relative h-5 w-9 rounded-full transition-colors",
                  state.settings[key] ? "bg-primary" : "bg-accent",
                )}
              >
                <span
                  className={cn(
                    "absolute top-0.5 size-4 rounded-full bg-background transition-transform",
                    state.settings[key] ? "translate-x-[1.15rem]" : "translate-x-0.5",
                  )}
                />
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}