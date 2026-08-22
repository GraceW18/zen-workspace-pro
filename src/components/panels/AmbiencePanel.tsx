import { useRef, useState } from "react";
import { ImageUp, Moon, Sun, Trash2 } from "lucide-react";
import { useFocus } from "@/lib/focus-store";
import { cn } from "@/lib/utils";
import { NumberStepper } from "@/components/ui/number-stepper";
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

  const theme = state.settings.theme;

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-sm">Appearance</h3>
        <p className="text-xs text-muted-foreground">Choose how Zhuoton looks.</p>
        <div className="mt-3 inline-flex rounded-lg border border-border bg-surface p-1">
          {(
            [
              { id: "dark" as const, label: "Dark", Icon: Moon },
              { id: "light" as const, label: "Light", Icon: Sun },
            ]
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              onClick={() => setSettings({ theme: id })}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors",
                theme === id
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:text-foreground",
              )}
              aria-pressed={theme === id}
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="border-t border-border pt-4">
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
          Scrim strength
          <NumberStepper
            value={state.settings.ambientOpacity}
            min={0}
            max={95}
            step={5}
            unit="%"
            onChange={(v) => setSettings({ ambientOpacity: v })}
          />
        </label>
      </div>

      <div className="border-t border-border pt-4">
        <h3 className="text-sm">Pomodoro rhythm</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {(
            [
              { key: "focusMinutes", label: "Focus", min: 5, max: 90, step: 5, unit: "min", presets: [15, 25, 45, 60] },
              { key: "shortMinutes", label: "Short break", min: 1, max: 30, step: 1, unit: "min", presets: [5, 10] },
              { key: "longMinutes", label: "Long break", min: 5, max: 60, step: 5, unit: "min", presets: [15, 30] },
              { key: "roundsBeforeLong", label: "Rounds per set", min: 2, max: 8, step: 1, unit: "", presets: [4] },
            ] as const
          ).map(({ key, label, min, max, step, unit, presets }) => (
            <div key={key} className="text-xs text-muted-foreground">
              <div className="mb-1.5">{label}</div>
              <NumberStepper
                value={state.settings[key]}
                min={min}
                max={max}
                step={step}
                unit={unit}
                onChange={(v) => setSettings({ [key]: v })}
              />
              {presets.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {presets.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setSettings({ [key]: p })}
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-[10px] transition-colors",
                        state.settings[key] === p
                          ? "border-primary bg-primary/15 text-primary"
                          : "border-border text-muted-foreground hover:border-primary/50 hover:text-foreground",
                      )}
                    >
                      {p}{unit}
                    </button>
                  ))}
                </div>
              )}
            </div>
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
                  state.settings[key]
                    ? "bg-primary"
                    // Off-track was bg-accent (#424941) which sits ~1
                    // shade above the panel surface (#2B302A) and
                    // visually disappears. Lifting to a clearly
                    // visible neutral makes the toggle read as a
                    // toggle even when off.
                    : "bg-foreground/20",
                )}
              >
                <span
                  className={cn(
                    // Positioned with `inset-y-0.5` + `left-0.5` /
                    // `right-0.5` instead of `translate-x-[1.15rem]`.
                    // The old translate math (1.15rem = 18.4px) was
                    // wider than the actual available travel inside
                    // a 36px pill with a 16px circle (max 16px), so
                    // the knob visibly jutted past the right edge in
                    // the on state. Using `right-0.5` when on
                    // guarantees the circle stays inside the pill
                    // regardless of sizing.
                    "absolute inset-y-0.5 size-4 rounded-full bg-background shadow-sm transition-all duration-200",
                    state.settings[key] ? "right-0.5" : "left-0.5",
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