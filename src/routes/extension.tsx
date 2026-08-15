import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, ArrowRight } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { cn } from "@/lib/utils";
import { ZhuotonLogo } from "@/components/ZhuotonLogo";
import { startGoogleOAuth } from "@/server/oauth.functions";

/*
Zhuoton sign-in screen: carousel (left) + auth card (right) for web <- need to change for mobile + extension view
*/

type SlidePhase = "focus" | "brew" | "rest";

const SLIDES: {
    phase: SlidePhase;
    tagline: string;
    heading: React.ReactNode;
    copy: React.ReactNode;
    tags: string[];
}[] = [
    {
        phase: "focus",
        tagline: "Focus Phase",
        heading: (
            <>
                Deep work, <em>without the noise.</em>
            </>
        ),
        copy: (
            <>
                A single-threaded workspace that protects your attention. One task, one timer. Always with you while you work.
            </>
        ),
        tags: ["Choose Your Focus Time", "Complete tasks and save your thoughts in notes"],
    },
    {
        phase: "brew",
        tagline: "Brew Phase",
        heading: (
            <>
                Pour attention in your work. <em>Set the timer.</em>
            </>
        ),
        copy: (
            <>
                Every Pomodoro block starts with a routine.
                Let the tea{" "} <strong>set the cadence</strong> of your work.
            </>
        ),
        tags: ["1-minute setup", "Sensory cue"],
    },
    {
        phase: "rest",
        tagline: "Rest Phase",
        heading: (
            <>
               Step back from the screen. <em>Take a sip of your tea.</em>
            </>
        ),
        copy: (
            <>
                Give yourself a break, you've earned it! Get your eyes off the screen and clear your head before the next block.
            </>
        ),
        tags: ["5-minute pause", "Relax your mind"],
    },
];

const PHASE_ACCENT: Record<SlidePhase, string> = {
  focus: "text-foreground",
  brew: "text-primary", // muted-matcha
  rest: "text-destructive", // terracotta (semantic "rest" color per design doc §9)
};
const PHASE_MARKER_BG: Record<SlidePhase, string> = {
  focus: "bg-foreground",
  brew: "bg-primary",
  rest: "bg-destructive",
};
const PHASE_DOT_BG: Record<SlidePhase, string> = {
  focus: "bg-foreground",
  brew: "bg-primary",
  rest: "bg-destructive",
};

const AUTO_ADVANCE_MS = 5200;

export function SignInScreen({
  onGuest,
  onSignedIn,
  checkFailed,
}: {
  onGuest: () => void;
  onSignedIn: (email: string) => void;
  /** True if the caller tried to check for an existing session and
   *  the check itself failed (network/server error) — as opposed to
   *  the check succeeding and finding no session. Shows a small,
   *  non-alarming notice rather than silently treating the person
   *  as signed out. */
  checkFailed?: boolean;
}) {
  const [slide, setSlide] = useState(0);
  const timerRef = useRef<number | null>(null);

  const restart = () => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      setSlide((s) => (s + 1) % SLIDES.length);
    }, AUTO_ADVANCE_MS);
  };

  useEffect(() => {
    restart();
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") {
        setSlide((s) => (s + 1) % SLIDES.length);
        restart();
      }
      if (e.key === "ArrowLeft") {
        setSlide((s) => (s - 1 + SLIDES.length) % SLIDES.length);
        restart();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const goTo = (i: number) => {
    setSlide((i + SLIDES.length) % SLIDES.length);
    restart();
  };

  return (
    <div className="relative grid min-h-screen grid-cols-1 bg-background text-foreground lg:grid-cols-2">
      {/* Backdrop glow — matches reference .app::before */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10"
        style={{
          background:
            "radial-gradient(ellipse 700px 600px at 22% 50%, color-mix(in oklab, var(--primary) 10%, transparent), transparent 60%)," +
            "radial-gradient(ellipse 500px 500px at 75% 80%, color-mix(in oklab, var(--destructive) 5%, transparent), transparent 60%)",
        }}
      />

      {/* Top bar */}
      <header className="absolute inset-x-0 top-0 z-10 grid grid-cols-2 items-center px-8 py-7 text-[11px] uppercase tracking-[0.14em] lg:grid-cols-4">
        <div className="flex items-center gap-3 text-left text-sm font-bold normal-case tracking-[0.06em]">
            <ZhuotonLogo size={28} />
          Zhuoton
        </div>
        <div className="hidden text-center text-primary lg:block">Work · Rest · Repeat</div>
        <div className="hidden text-right text-primary lg:block">V 1.0</div>
        <div className="text-right">EN · United States</div>
      </header>

      {/* Left — carousel */}
      <section className="relative flex min-h-screen flex-col justify-between border-r border-border/60 px-8 pb-16 pt-28 lg:px-16 lg:pt-32">
        <div className="carousel-root relative flex flex-1 items-center">
          {SLIDES.map((s, i) => (
            <article
              key={s.phase}
              className={cn(
                "slide grid grid-cols-1 items-center gap-10 transition-[opacity,transform] duration-[900ms] ease-[cubic-bezier(.4,0,.2,1)] lg:absolute lg:inset-0 lg:grid-cols-2",
                i === slide
                  ? "static pointer-events-auto opacity-100 [transform:translateY(0)]"
                  : "pointer-events-none absolute opacity-0 [transform:translateY(14px)]",
              )}
              data-active={i === slide}
            >
              <div className="pr-2">
                <div className={cn("mb-[18px] h-0.5 w-[38px] rounded-sm", PHASE_MARKER_BG[s.phase])} />
                <div
                  className={cn(
                    "mb-[22px] inline-block text-[11px] font-semibold uppercase tracking-[0.22em]",
                    PHASE_ACCENT[s.phase],
                  )}
                >
                  {s.tagline}
                </div>
                <h1 className="mb-[22px] text-[clamp(34px,3.4vw,52px)] font-light leading-[1.05] tracking-[-0.02em]">
                  {s.heading}
                </h1>
                <p className="mb-[26px] max-w-[420px] text-sm font-light leading-relaxed text-muted-foreground">
                  {s.copy}
                </p>
                <div className="flex flex-wrap gap-2">
                  {s.tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface/35 px-3 py-[7px] text-[11px] tracking-wide text-muted-foreground backdrop-blur-sm"
                    >
                      <span className={cn("size-1.5 rounded-full", PHASE_DOT_BG[s.phase])} />
                      {t}
                    </span>
                  ))}
                </div>
              </div>

              <div className="mx-auto flex aspect-square w-full max-w-[380px] items-center justify-center lg:mx-0 lg:ml-auto lg:max-w-[460px]">
                {s.phase === "focus" && <FocusIllustration active={i === slide} />}
                {s.phase === "brew" && <BrewIllustration active={i === slide} />}
                {s.phase === "rest" && <RestIllustration active={i === slide} />}
              </div>
            </article>
          ))}

          {/* Arrows */}
          <button
            aria-label="Previous slide"
            onClick={() => goTo(slide - 1)}
            className="absolute left-0 top-1/2 z-10 hidden size-[46px] -translate-y-1/2 -translate-x-[110%] items-center justify-center rounded-full border border-border bg-surface/60 text-foreground backdrop-blur-md transition-all hover:scale-105 hover:border-foreground hover:bg-surface/90 lg:flex"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-4">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <button
            aria-label="Next slide"
            onClick={() => goTo(slide + 1)}
            className="absolute right-0 top-1/2 z-10 hidden size-[46px] -translate-y-1/2 translate-x-[110%] items-center justify-center rounded-full border border-border bg-surface/60 text-foreground backdrop-blur-md transition-all hover:scale-105 hover:border-foreground hover:bg-surface/90 lg:flex"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-4">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>

        {/* Progress row — each slide gets a distinct progress-bar animation,
            matching reference variants v1/v2/v3 */}
        <div className="mt-10 flex items-center gap-[18px] text-[12px] tracking-[0.14em] text-muted-foreground">
          <div className="text-sm font-semibold text-foreground">
            <span className="inline-block min-w-[18px]">{String(slide + 1).padStart(2, "0")}</span>
            <span className="opacity-40"> / {String(SLIDES.length).padStart(2, "0")}</span>
          </div>
          <ProgressTrack variant={slide} />
          <div className="ml-auto flex gap-2">
            {SLIDES.map((s, i) => (
              <span
                key={s.phase}
                className={cn(
                  "size-[5px] rounded-full transition-all duration-300",
                  i === slide ? cn("scale-[1.4]", PHASE_DOT_BG[s.phase]) : "bg-muted-foreground/25",
                )}
              />
            ))}
          </div>
        </div>

        <div className="mt-7 flex items-center justify-between text-[11px] uppercase tracking-[0.16em] text-muted-foreground/70">
          <div className="flex gap-5">
            <a href="#" className="hover:text-foreground">Privacy</a>
            <a href="#" className="hover:text-foreground">Terms</a>
            <a href="#" className="hover:text-foreground">Status</a>
          </div>
        </div>
      </section>

      {/* Right — auth card */}
      <section className="flex min-h-screen flex-col px-8 pb-10 pt-28 lg:px-16 lg:pt-32">
        <div className="m-auto w-full max-w-[480px] self-center">
          <div className="mb-[22px] text-[11px] uppercase tracking-[0.24em] text-primary">
            A quieter way to <span className="text-destructive">work</span>
          </div>
          <h1 className="mb-7 text-[clamp(48px,6vw,72px)] font-extrabold leading-[0.9] tracking-[-0.04em]">
            Zhuo<span className="mx-1 inline-block size-3 translate-y-1 rounded-full bg-destructive align-top" />
            <span className="font-normal text-transparent [-webkit-text-stroke:1.5px_var(--foreground)]">
              ton
            </span>
          </h1>

          <SignInCard onGuest={onGuest} onSignedIn={onSignedIn} />
          {checkFailed && (
            <p className="mt-4 text-center text-xs text-muted-foreground">
              Couldn't check for an existing session — sign in again, or{" "}
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="underline underline-offset-2 hover:text-foreground"
              >
                retry
              </button>
              .
            </p>
          )}
        </div>

      </section>
    </div>
  );
}

// Auth card — email/password, OAuth buttons, guest link

export type SignInCardProps = {
  onGuest: () => void;
  onSignedIn: (email: string) => void;
};

export function SignInCard({
  onGuest,
  onSignedIn,
}: SignInCardProps) {
  const [mode, setMode] = useState<"sign-in" | "create">("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The Google OAuth start server function. `useServerFn` returns a
  // client-side callable that, on invocation, hits the server, where
  // startGoogleOAuth throws a 302 to Google's auth endpoint. The
  // framework serialises that redirect back to the browser, which
  // follows it. The Promise from this call resolves only on error
  // (e.g. unconfigured env); the success path is "browser navigated
  // away" so we never see a resolved value here.
  const startGoogleSignIn = useServerFn(startGoogleOAuth);

  const handleGoogleClick = () => {
    setError(null);
    startGoogleSignIn().catch((err: Error) => {
      // The redirect path won't reach this catch — the browser
      // navigates away first. Anything that lands here is a real
      // failure (most commonly: secrets not configured -> AuthError
      // with code "oauth_not_configured", surfaced by oauth.functions.ts).
      setError(err.message || "Google sign-in failed to start.");
    });
  };

  // NOTE — email/password submission wiring (server function call,
  // password hashing, session cookie) lands with the auth-backend
  // half of this feature; this screen intentionally only validates
  // shape client-side and leaves a single clear call-site below for
  // that wiring so it isn't guessed at half-built here.
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError("Enter both an email and a password.");
      return;
    }
    setBusy(true);
    try {
      // TODO(auth-backend): replace with the real server function call
      // once it exists — e.g. await signIn({ email, password, keepSignedIn })
      // or await createAccount({ email, password }) depending on `mode`.
      // Left as a throw so this can't silently pretend to work.
      throw new Error("not-yet-wired");
    } catch {
      setError("Sign-in isn't connected yet — this screen is UI-only for now.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative rounded-[14px] border border-border bg-surface p-[30px] shadow-[0_30px_60px_-30px_rgba(0,0,0,0.4)] before:absolute before:left-6 before:top-0 before:h-0.5 before:w-[38px] before:rounded-sm before:bg-destructive">
      <div className="mb-[22px] flex items-center justify-between">
        <h2 className="text-[22px] font-semibold tracking-[-0.01em]">
          {mode === "sign-in" ? "Sign in" : "Create account"}
        </h2>
      </div>

      <form onSubmit={handleSubmit} noValidate>
        <div className="mb-4">
          <label className="mb-1.5 block text-[10px] tracking-[0.18em] text-primary">EMAIL</label>
          <input
            type="email"
            autoComplete="email"
            placeholder="you@studio.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-border bg-background/70 px-3.5 py-[13px] text-sm text-foreground outline-none transition-colors focus:border-primary"
          />
        </div>

        <div className="relative mb-1">
          <label className="mb-1.5 block text-[10px] tracking-[0.18em] text-primary">PASSWORD</label>
          <input
            type={showPassword ? "text" : "password"}
            autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
            placeholder="••••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-lg border border-border bg-background/70 px-3.5 py-[13px] pr-11 text-sm text-foreground outline-none transition-colors focus:border-primary"
          />
          <button
            type="button"
            aria-label={showPassword ? "Hide password" : "Show password"}
            onClick={() => setShowPassword((v) => !v)}
            className="absolute right-3.5 top-[38px] text-primary"
          >
            {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </div>

        <div className="mb-[22px] mt-1.5 flex items-center justify-between text-xs text-muted-foreground">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={keepSignedIn}
              onChange={(e) => setKeepSignedIn(e.target.checked)}
              className="accent-primary"
            />
            Keep me signed in
          </label>
          {mode === "sign-in" && (
            <a href="#" className="text-destructive">
              Forgot password?
            </a>
          )}
        </div>

        {error && (
          <p role="alert" className="mb-4 text-xs text-destructive">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-foreground py-3.5 text-sm font-semibold text-background transition-[opacity,transform] hover:-translate-y-px hover:opacity-90 disabled:opacity-60"
        >
          {busy ? "Working…" : mode === "sign-in" ? "Sign in" : "Create account"}
          <ArrowRight className="size-3.5" />
        </button>
      </form>

      <div className="mt-[18px] text-center text-xs text-muted-foreground">
        {mode === "sign-in" ? (
          <>
            New to Zhuoton?{" "}
            <button type="button" onClick={() => setMode("create")} className="text-foreground">
              Create an account
            </button>
          </>
        ) : (
          <>
            Already have an account?{" "}
            <button type="button" onClick={() => setMode("sign-in")} className="text-foreground">
              Sign in
            </button>
          </>
        )}
      </div>

      <div className="my-6 flex items-center gap-3.5 text-[10px] tracking-[0.22em] text-primary before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
        Or continue with
      </div>

      <div className="grid grid-cols-2 gap-2">
        <OAuthButton
          label="Google"
          onClick={handleGoogleClick}
          icon={
            <svg viewBox="0 0 24 24" fill="currentColor" className="size-3.5">
              <path d="M21.35 11.1H12v3.2h5.35c-.23 1.5-1.62 4.4-5.35 4.4-3.22 0-5.85-2.67-5.85-5.95S8.78 6.8 12 6.8c1.83 0 3.06.78 3.76 1.45l2.56-2.47C16.7 4.3 14.55 3.4 12 3.4 6.85 3.4 2.65 7.6 2.65 12.75s4.2 9.35 9.35 9.35c5.4 0 8.98-3.8 8.98-9.15 0-.61-.07-1.08-.18-1.85z" />
            </svg>
          }
        />
        {/* Microsoft / Entra ID — button renders per spec; OAuth wiring
            deliberately deferred (tracked separately, not built yet). */}
        <OAuthButton
          label="Microsoft"
          onClick={() => setError("Microsoft sign-in is coming soon.")}
          icon={
            <svg viewBox="0 0 24 24" fill="currentColor" className="size-3.5">
              <path d="M2 3h9v9H2zm11 0h9v9h-9zM2 14h9v9H2zm11 0h9v9h-9z" />
            </svg>
          }
        />
        <span />
      </div>

      <a
        href="#"
        onClick={(e) => {
          e.preventDefault();
          onGuest();
        }}
        className="mt-[18px] block text-center text-xs text-destructive"
      >
        Continue as guest →
      </a>
    </div>
  );
}

function OAuthButton({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center justify-center gap-1.5 rounded-lg border border-border px-2.5 py-2.5 text-xs text-foreground transition-colors hover:border-foreground hover:bg-foreground/5"
    >
      {icon}
      {label}
    </button>
  );
}

// ============================================================
// Progress track — 3 distinct per-slide animations (v1/v2/v3)
// ============================================================

function ProgressTrack({ variant }: { variant: number }) {
  return (
    <div className="relative h-1 w-[220px] overflow-hidden rounded-full bg-foreground/10">
      {variant === 0 && (
        <span
          key="v1"
          className="absolute inset-0 origin-left rounded-full"
          style={{
            background: "linear-gradient(90deg, var(--primary), var(--foreground))",
            animation: "zt-fill-left 3.6s cubic-bezier(.65,.05,.36,1) infinite",
          }}
        />
      )}
      {variant === 1 && (
        <span key="v2">
          <span
            className="absolute inset-0 origin-left rounded-full bg-primary"
            style={{ animation: "zt-fill-left 3.6s cubic-bezier(.65,.05,.36,1) infinite" }}
          />
          {[0, 0.45, 0.9].map((delay, i) => (
            <span
              key={i}
              className="absolute -top-2 h-2 w-1.5 rounded-full bg-primary"
              style={{
                left: ["12%", "50%", "88%"][i],
                animation: `zt-drop-fall 3.6s ease-in infinite`,
                animationDelay: `${delay}s`,
              }}
            />
          ))}
        </span>
      )}
      {variant === 2 && (
        <span key="v3" className="relative block h-full">
          <span
            className="absolute inset-0 origin-left rounded-full bg-destructive"
            style={{ animation: "zt-breath 4.2s ease-in-out infinite" }}
          />
          <span
            className="absolute -top-[7px] size-[18px] rounded-full border-[1.5px] border-destructive"
            style={{ animation: "zt-pulse-dot 4.2s ease-in-out infinite" }}
          />
        </span>
      )}
    </div>
  );
}

// ============================================================
// SVG illustrations — each wrapped so its keyframe animations are
// only "running" while `active` is true (i.e. this is its slide),
// and reset to "paused" (and thus back to frame 0 on next activation,
// since CSS restarts a paused-then-removed animation from 0%) the
// rest of the time. See the header comment for why this matters.
// ============================================================

function IllustrationShell({
  active,
  children,
  className,
}: {
  active: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "illu-shell w-full transition-[opacity,transform] duration-1000 ease-out",
        active ? "scale-100 opacity-100" : "scale-[0.96] opacity-0",
        className,
      )}
      data-playing={active}
    >
      {children}
    </div>
  );
}

function FocusIllustration({ active }: { active: boolean }) {
  return (
    <IllustrationShell active={active}>
      <svg viewBox="0 0 360 360" className="w-full [&_*]:[vector-effect:non-scaling-stroke]">
        <circle cx="180" cy="190" r="140" stroke="var(--foreground)" strokeOpacity="0.08" strokeWidth="1.5" fill="none" />

        <g
          fill="none"
          stroke="var(--foreground)"
          strokeWidth="6.5"
          strokeOpacity="0.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {["M148 135 C 132 110, 162 88, 146 60 C 132 38, 156 22, 142 4",
            "M180 130 C 164 105, 194 82, 178 55 C 164 32, 188 16, 174 -2",
            "M212 135 C 196 110, 226 88, 210 60 C 196 38, 220 22, 206 4"].map((d, i) => (
            <path
              key={i}
              d={d}
              style={{
                strokeDasharray: 60,
                strokeDashoffset: 60,
                animation: active ? "zt-steam-rise 3.2s ease-in-out infinite" : "none",
                animationDelay: `${i * 0.6}s`,
              }}
            />
          ))}
        </g>

        <ellipse cx="180" cy="306" rx="118" ry="11" opacity="0.75" stroke="var(--foreground)" strokeWidth="5" fill="none" strokeLinecap="round" />
        <ellipse cx="180" cy="306" rx="84" ry="6" opacity="0.45" stroke="var(--foreground)" strokeWidth="3.2" fill="none" strokeLinecap="round" />

        <path
          d="M100 150 L260 150 L246 274 Q246 296, 224 296 L136 296 Q114 296, 114 274 Z"
          stroke="var(--foreground)"
          strokeWidth="5"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <ellipse cx="180" cy="151" rx="78" ry="9" stroke="var(--primary)" strokeWidth="5" fill="color-mix(in oklab, var(--primary) 22%, transparent)" strokeLinecap="round" />
        <ellipse cx="180" cy="151" rx="58" ry="5" stroke="var(--primary)" strokeWidth="3.2" fill="color-mix(in oklab, var(--primary) 30%, transparent)" strokeLinecap="round" opacity="0.85" />

        <path
          d="M260 180 Q308 180, 308 222 Q308 264, 260 264"
          stroke="var(--foreground)"
          strokeWidth="5"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M132 168 L138 268" stroke="var(--foreground)" strokeWidth="3.2" fill="none" strokeLinecap="round" opacity="0.4" />
      </svg>
    </IllustrationShell>
  );
}

function BrewIllustration({ active }: { active: boolean }) {
  return (
    <IllustrationShell active={active}>
      <svg
        viewBox="0 0 360 360"
        className="w-full [&_*]:[vector-effect:non-scaling-stroke]"
      >
        {/* Background circle */}
        <circle
          cx="180"
          cy="200"
          r="140"
          stroke="var(--foreground)"
          strokeOpacity="0.08"
          strokeWidth="1.5"
          fill="none"
        />

        {/* Tea inside teapot */}

        {/* Main tea body */}
        <path
        d="
            M123 197
            Q145 202, 170 199
            Q195 196, 220 199
            Q245 202, 267 196
            L264 236
            Q260 253, 230 255
            L160 255
            Q130 252, 124 232
            Z
        "
        fill="color-mix(in oklab, var(--primary) 62%, transparent)"
        stroke="none"
        opacity="0.9"
        />

        {/* Wavy tea surface */}
        <path
        d="M123 197 Q145 202, 170 199 Q195 196, 220 199 Q245 202, 267 196"
        stroke="var(--primary)"
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
        style={{
            animation: active
            ? "zt-tea-surface 3s ease-in-out infinite"
            : "none",
        }}
        />

        {/* Tea bubbles */}
        {[
        { cx: 157, cy: 218, r: 3, delay: 0 },
        { cx: 184, cy: 208, r: 2.2, delay: 0.7 },
        { cx: 211, cy: 224, r: 3.2, delay: 1.2 },
        { cx: 238, cy: 211, r: 2, delay: 0.4 },
        { cx: 224, cy: 239, r: 1.8, delay: 1.7 },
        ].map((b, i) => (
        <circle
            key={`tea-bubble-${i}`}
            cx={b.cx}
            cy={b.cy}
            r={b.r}
            fill="none"
            stroke="var(--primary)"
            strokeWidth="1.8"
            opacity="0.75"
            style={{
            transformOrigin: "center",
            animation: active
                ? "zt-bubble 2.8s ease-in-out infinite"
                : "none",
            animationDelay: `${b.delay}s`,
            }}
        />
        ))}

        {/* =====================================================
            TEAPOT OUTLINE
            ===================================================== */}

        <g
          fill="none"
          stroke="var(--foreground)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {/* Main body */}
          <path d="M120 195 Q120 165, 160 165 L230 165 Q270 165, 270 195 Q270 245, 230 255 L160 255 Q120 245, 120 195 Z" />

          {/* Lid */}
          <ellipse cx="195" cy="165" rx="42" ry="6" />

          {/* Lid handle */}
          <path d="M188 165 Q188 150, 195 150 Q202 150, 202 165" />
          <circle cx="195" cy="146" r="5" />

          {/* Spout */}
          <path d="M270 195 Q310 190, 314 162 L298 154 Q292 178, 270 180" />

          {/* Handle */}
          <path d="M120 195 Q86 195, 86 218 Q86 240, 120 240" />
        </g>

        {/* =====================================================
            TEA FLOWING THROUGH THE SPOUT
            ===================================================== */}

        <path
          d="M270 187 Q300 184, 306 158"
          stroke="var(--primary)"
          strokeWidth="5"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            strokeDasharray: "16 12",
            strokeDashoffset: 0,
            animation: active
              ? "zt-pour-flow 1.1s linear infinite"
              : "none",
          }}
        />

        {/* =====================================================
            SIDEWAYS TEA SPLASHES
            ===================================================== */}

        <g transform="translate(0 -20)">
        {/* Main upward-right teardrop */}
        <path
        d="M316 162
            C319 156, 326 153, 331 157
            C335 161, 333 168, 328 171
            C323 174, 317 170, 316 162 Z"
        fill="var(--primary)"
        opacity="0.9"
        style={{
            transformOrigin: "center",
            animation: active
            ? "zt-spill-drop-up 1.8s ease-out infinite"
            : "none",
        }}
        />

        {/* Middle-right rounded teardrop */}
        <path
        d="M323 178
            C327 172, 335 172, 340 176
            C345 180, 343 187, 338 190
            C332 192, 325 187, 323 178 Z"
        fill="var(--primary)"
        opacity="0.82"
        style={{
            transformOrigin: "center",
            animation: active
            ? "zt-spill-drop-side 2s ease-out infinite"
            : "none",
            animationDelay: "0.4s",
        }}
        />

        {/* Lower-right falling teardrop */}
        <path
        d="M327 196
            C330 190, 337 190, 341 194
            C345 198, 344 205, 340 209
            C335 212, 329 207, 327 196 Z"
        fill="var(--primary)"
        opacity="0.78"
        style={{
            transformOrigin: "center",
            animation: active
            ? "zt-spill-drop-down 2.1s ease-out infinite"
            : "none",
            animationDelay: "0.8s",
        }}
        />

        {/* Small upward splash */}
        <path
        d="M319 169
            C321 165, 325 164, 328 166
            C330 169, 328 173, 325 175
            C322 176, 319 173, 319 169 Z"
        fill="var(--primary)"
        opacity="0.7"
        style={{
            transformOrigin: "center",
            animation: active
            ? "zt-spill-drop-up 1.7s ease-out infinite"
            : "none",
            animationDelay: "0.9s",
        }}
        />
        </g>

        {/* Tiny round droplets */}
        <circle
        cx="337"
        cy="170"
        r="2.5"
        fill="var(--primary)"
        style={{
            animation: active
            ? "zt-spill-dot-up 1.7s ease-out infinite"
            : "none",
            animationDelay: "0.25s",
        }}
        />

        <circle
        cx="345"
        cy="185"
        r="2"
        fill="var(--primary)"
        style={{
            animation: active
            ? "zt-spill-dot-side 1.9s ease-out infinite"
            : "none",
            animationDelay: "0.65s",
        }}
        />

        <circle
        cx="338"
        cy="215"
        r="1.8"
        fill="var(--primary)"
        style={{
            animation: active
            ? "zt-spill-dot-down 2s ease-out infinite"
            : "none",
            animationDelay: "1s",
        }}
        />

        {/* =====================================================
            RECEIVING CUP
            ===================================================== */}

        <g
          fill="none"
          stroke="var(--foreground)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M192 272 L262 272 L256 322 Q256 332, 246 332 L208 332 Q198 332, 198 322 Z" />

          <path d="M262 284 Q284 284, 284 298 Q284 312, 262 312" />
        </g>

        {/* Tea inside receiving cup */}
        <ellipse
          cx="227"
          cy="272"
          rx="34"
          ry="5"
          stroke="var(--primary)"
          strokeWidth="3.2"
          fill="color-mix(in oklab, var(--primary) 30%, transparent)"
          strokeLinecap="round"
          opacity="0.9"
        />

        <path
          d="
            M195 274
            L259 274
            L255 318
            Q254 326, 246 328
            L208 328
            Q201 326, 200 318
            Z
          "
          fill="color-mix(in oklab, var(--primary) 35%, transparent)"
          stroke="none"
          opacity="0.8"
        />
      </svg>
    </IllustrationShell>
  );
}

function RestIllustration({ active }: { active: boolean }) {
  return (
    <IllustrationShell active={active}>
      <svg viewBox="0 0 360 360" className="w-full [&_*]:[vector-effect:non-scaling-stroke]">
        <circle cx="180" cy="200" r="142" stroke="var(--foreground)" strokeOpacity="0.08" strokeWidth="1.5" fill="none" />
        <circle cx="180" cy="200" r="112" stroke="var(--foreground)" strokeWidth="5" fill="none" strokeLinecap="round" />
        <circle cx="180" cy="200" r="96" stroke="var(--foreground)" strokeWidth="3.2" fill="none" strokeLinecap="round" opacity="0.55" />
        <circle cx="180" cy="200" r="96" fill="color-mix(in oklab, var(--destructive) 10%, transparent)" />

        {[22, 22, 22].map((r, i) => (
          <circle
            key={i}
            cx="180"
            cy="200"
            r={r}
            stroke="var(--destructive)"
            strokeWidth="5"
            fill="none"
            style={{
              transformOrigin: "center",
              animation: active ? "zt-ripple-out 3.4s ease-out infinite" : "none",
              animationDelay: `${i * 1.1}s`,
              opacity: 0,
            }}
          />
        ))}

        <g
          style={{
            transformOrigin: "center",
            animation: active ? "zt-leaf-drift 5.4s ease-in-out infinite" : "none",
          }}
        >
          <path
            d="M146 172 Q164 160, 184 168 Q178 192, 156 196 Q138 188, 146 172 Z"
            stroke="var(--destructive)"
            strokeWidth="5"
            fill="color-mix(in oklab, var(--destructive) 28%, transparent)"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M150 178 Q166 174, 182 180" stroke="var(--destructive)" strokeWidth="3.2" fill="none" strokeLinecap="round" opacity="0.7" />
          <path
            d="M204 218 Q222 210, 236 220 Q228 240, 210 240 Q198 232, 204 218 Z"
            stroke="var(--destructive)"
            strokeWidth="5"
            fill="color-mix(in oklab, var(--destructive) 28%, transparent)"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M208 224 Q222 222, 234 226" stroke="var(--destructive)" strokeWidth="3.2" fill="none" strokeLinecap="round" opacity="0.7" />
        </g>

        <path
          d="M264 128 C 276 108, 256 92, 272 72 C 286 52, 270 32, 284 12"
          stroke="var(--destructive)"
          strokeWidth="6.5"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.9"
          style={{
            strokeDasharray: 70,
            strokeDashoffset: 70,
            animation: active ? "zt-curl-rise 4s ease-in-out infinite" : "none",
          }}
        />
      </svg>
    </IllustrationShell>
  );
};