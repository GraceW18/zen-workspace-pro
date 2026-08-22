import React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  CalendarDays,
  Command,
  Check,
  Download,
  GitBranch,
  ImageIcon,
  ListTodo,
  MessageSquarePlus,
  Plug,
  ShieldBan,
  SquarePen,
  Timer,
  TrendingUp,
} from "lucide-react";
import { ZhuotonLogo } from "@/components/ZhuotonLogo";
import { CommandPalette } from "@/components/CommandPalette";
import heroShot from "@/assets/bg-dunes.jpg";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Zhuoton - Brew Your Focus" },
      {
        name: "description",
        content:
          "A Chrome extension and web workspace with a tunable pomodoro timer, site blocker, tagged to-dos, Google Calendar sync, notes, and a focus heatmap.",
      },
      { property: "og:title", content: "Zhuoton — the focus layer for your browser" },
      {
        property: "og:description",
        content:
          "Pomodoro, site blocking, tasks, calendar, notes and analytics — in-page and full screen.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Landing,
});

const FEATURES = [
  { icon: Timer, title: "Pomodoro, Your Rhythm", body: "Focus, short and long intervals are all tunable. Auto-chain rounds, or stop after each one." },
  { icon: ShieldBan, title: "A Site Blocker to Remind You", body: "Soft blocks make you wait. Strict blocks don't open until the round ends." },
  { icon: ListTodo, title: "Tasks with tags", body: "Tag, estimate in pomodoros, filter, and pin one task to the timer ring." },
  { icon: CalendarDays, title: "Simple Calendar", body: "Google Calendar rendered as a single calm column. Next event surfaces inside the timer." },
  { icon: TrendingUp, title: "Activity Heatmap", body: "Nineteen weeks of focus minutes, streaks, and a weekly rhythm bar." },
  { icon: SquarePen, title: "Notes that Travel", body: "Write in the panel, download as Markdown, HTML, or plain text — your notes, your format." },
  { icon: ImageIcon, title: "Your own Ambience", body: "Upload any photo or GIF, dial the scrim, and make the surface yours." },
  { icon: Plug, title: "Integrations that Respect the Work", body: "Google Calendar for time. Tasks stay where you can see them." },
];

const PRICING = [
  {
    name: "Free",
    price: "$0",
    line: "Everything solo focus needs",
    items: ["Pomodoro + shield", "Tasks with tags", "Local notes", "30-day activity"],
  },
  {
    name: "Pro",
    price: "$6",
    line: "per month, billed yearly",
    featured: true,
    items: [
      "Google Calendar sync",
      "Note export (Markdown, HTML, TXT, CSV)",
      "Unlimited history + heatmap",
      "Custom backgrounds & presets",
      "Cross-device state",
    ],
  },
  {
    name: "Teams",
    price: "$9",
    line: "per seat, per month",
    items: ["Shared shield policies", "Team focus rituals", "Aggregate insights", "SSO + admin"],
  },
];

function Landing() {
  const [showCmd, setShowCmd] = React.useState(false);
  const download = () => {
    window.location.href = "https://github.com/GraceW18/zen-workspace-pro/releases/latest/download/zhuoton-extension.zip";
  };

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3.5">
          <div className="flex items-center gap-2">
            <ZhuotonLogo size={28} />
            <span className="font-brand text-lg font-semibold">Zhuoton</span>
          </div>
          <nav className="flex items-center gap-2 text-sm">
            <Link
              to="/app"
              className="rounded-full bg-primary px-4 py-1.5 font-medium text-primary-foreground"
            >
              Open workspace
            </Link>
          </nav>
        </div>
      </header>

      <section className="relative overflow-hidden">
        <img
          src={heroShot}
          alt="Warm dune landscape at golden hour"
          width={1536}
          height={1024}
          className="absolute inset-0 size-full object-cover opacity-25"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-background/70 via-background/90 to-background" />
        <div className="relative mx-auto max-w-3xl px-6 py-24 text-center md:py-32">
          <span className="rounded-full border border-border px-3 py-1 text-[0.7rem] uppercase tracking-[0.2em] text-muted-foreground">
            Chrome Extension · Web Application
          </span>
          <h1 className="mt-6 text-5xl leading-[1.05] md:text-7xl">
            The focus layer that travels with every tab.
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-base text-muted-foreground">
            A tunable pomodoro, a site blocker to keep you in the right direction, tagged tasks, your calendar without
            the noise, and notes you can download in any format. In-page when you need it. Full
            screen when you don't.
          </p>
          <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/app"
              className="rounded-full border border-border px-6 py-3 text-sm font-medium transition-colors hover:bg-accent"
            >
              Open the Workspace
            </Link>
            <button
              onClick={() => setShowCmd(true)}
              className="flex items-center gap-2 rounded-full border border-border
                        px-6 py-3 text-sm font-medium hover:bg-accent"
            >
              <Command className="size-4" /> Try ⌘K
            </button>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="grid gap-4 md:grid-cols-2">
          <Link
            to="/app"
            className="panel group flex flex-col justify-between gap-6 p-7 transition-colors hover:border-primary/60"
          >
            <div>
              <p className="text-[0.7rem] uppercase tracking-[0.2em] text-primary">
                View One · Full workspace
              </p>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                The same product, expanded. A Today canvas with timer, tasks, calendar and heatmap side
                by side, plus every page at full width.
              </p>
            </div>
            <span className="text-sm text-foreground group-hover:text-primary">Open →</span>
          </Link>

          <button
            type="button"
            onClick={() => setShowCmd(true)}
            className="panel group flex flex-col justify-between gap-6 p-7 text-left transition-colors hover:border-primary/60"
          >
            <div>
              <p className="text-[0.7rem] uppercase tracking-[0.2em] text-primary">
                View Two · Command palette
              </p>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                Take a peek at the features
                {/* TO BE ADDED
                Press ⌘K from anywhere in the app to jump to any panel, start a timer, add a task, or
                change settings — without lifting your hands from the keyboard.
                */}
              </p>
            </div>
            <span className="text-sm text-foreground group-hover:text-primary">Open →</span>
          </button>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-10">
        <h2 className="text-3xl">Everything in one simple surface</h2>
        <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((f) => (
            <div key={f.title} className="panel p-5">
              <f.icon className="size-4 text-primary" />
              <h3 className="mt-3 text-lg leading-snug">{f.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16">
        <h2 className="text-3xl">Features</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Free forever for your normal focus sessions. No Pro features (at the moment). No need to sign up for an account.
          Making an account is only needed if you want to save your activity.
        </p>
      </section>

            <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="panel grid gap-8 p-8 md:grid-cols-[1.1fr_1fr] md:items-center">
          <div>
            <span className="rounded-full border border-border px-3 py-1 text-[0.7rem] uppercase tracking-[0.2em] text-primary">
              Chrome extension
            </span>
            <h2 className="mt-4 text-3xl">Get Zhuoton in your browser</h2>
            <p className="mt-3 max-w-md text-sm leading-relaxed text-muted-foreground">
              Zhuoton isn't on the Chrome Web Store — it's a free, unpacked
              extension you load yourself in about a minute. No account,
              no review wait, no listing fee passed on to you.
            </p>
            <button
              onClick={download}
              className="mt-6 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Download className="size-4" /> Download latest release
            </button>
          </div>
          <ol className="space-y-3 text-sm text-muted-foreground">
            {[
              "Download and unzip the release above.",
              <>Open <code className="rounded bg-accent px-1.5 py-0.5 text-foreground">chrome://extensions</code> in Chrome.</>,
              "Toggle Developer mode on, top-right corner.",
              <><span className="text-foreground">Load unpacked</span> → select the unzipped folder.</>,
            ].map((step, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[0.7rem] font-semibold text-primary">
                  {i + 1}
                </span>
                <span className="leading-relaxed">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto max-w-6x1 px-6 pb-20">
        <div className="panel flex flex-col items-start gap-5 p-8 sm:flex-row sm:items-center sm: justify-between">
          <div className="flex items-start gap-4">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
              <MessageSquarePlus className="size-5" />
            </span>
          </div>
            <h2 className="text-xl">Found a bug or want a new feature?</h2>
            <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted-foreground">
              Zhuoton is open source. File an issue, open a PR, or just see what's cooking.
            </p>
        </div>
        <a href="https://github.com/GraceW18/zen-workspace-pro"
          target="_blank"
          rel="noreferrer"
          className="flex shrink-0 items-center gap-2 rounded-full border border-border px-5 py-2.5 text-sm font-medium transition-colors hover:bg-accent">
            <GitBranch className="size-4" /> View on GitHub
          </a>
      </section>

      <footer className="border-t border-border/60 py-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-6 text-xs text-muted-foreground">
          <span><span className="font-brand">Zhuoton</span> — local-first focus for the open web.</span>
          <div className="flex gap-4">
            <Link to="/app" className="hover:text-foreground">
              Workspace
            </Link>
          </div>
        </div>
      </footer>
      <CommandPalette open={showCmd} onClose={() => setShowCmd(false)} />
    </div>
  );
}