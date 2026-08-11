import React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  CalendarDays,
  Command,
  Check,
  Chrome,
  Download,
  ImageIcon,
  ListTodo,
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
          "A Chrome extension and web workspace with a tunable pomodoro timer, site blocker, tagged to-dos, Google Calendar, notes synced to Obsidian or Notion, and a focus heatmap.",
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
  { icon: Timer, title: "Pomodoro, your rhythm", body: "Focus, short and long intervals are all tunable. Auto-chain rounds, or stop after each one." },
  { icon: ShieldBan, title: "A shield that holds", body: "Soft blocks make you wait. Strict blocks don't open until the round ends." },
  { icon: ListTodo, title: "Tasks with tags", body: "Tag, estimate in pomodoros, filter, and pin one task to the timer ring." },
  { icon: CalendarDays, title: "Calendar, quieted", body: "Google Calendar rendered as a single calm column. Next event surfaces inside the timer." },
  { icon: TrendingUp, title: "Activity heatmap", body: "Nineteen weeks of focus minutes, streaks, and a weekly rhythm bar." },
  { icon: SquarePen, title: "Notes that leave", body: "Write in the panel, push to your Obsidian vault or a Notion database." },
  { icon: ImageIcon, title: "Your own ambience", body: "Upload any photo or GIF, dial the scrim, and make the surface yours." },
  { icon: Plug, title: "Two-way integrations", body: "Google Calendar for time, Obsidian or Notion for everything you write down." },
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
      "Obsidian / Notion two-way sync",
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
    fetch("/zhuoton-extension.zip")
      .then((res) => {
        if (!res.ok) throw new Error(`Download failed: ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "zhuoton-extension.zip";
        a.click();
        URL.revokeObjectURL(a.href);
      })
      .catch((err) => alert(err.message));
  };

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3.5">
          <div className="flex items-center gap-2">
            <ZhuotonLogo size={28} />
            <span className="text-display text-lg">Zhuoton</span>
          </div>
          <nav className="flex items-center gap-2 text-sm">
            <Link
              to="/extension"
              className="hidden rounded-full px-3 py-1.5 text-muted-foreground transition-colors hover:text-foreground sm:block"
            >
              Extension view
            </Link>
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
            Chrome extension · MV3 · ⌘K everywhere
          </span>
          <h1 className="mt-6 text-5xl leading-[1.05] md:text-7xl">
            The focus layer that travels with every tab.
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-base text-muted-foreground">
            A tunable pomodoro, a shield that actually holds, tagged tasks, your calendar without
            the noise, and notes that land in Obsidian or Notion. In-page when you need it. Full
            screen when you don't.
          </p>
          <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/extension"
              className="flex items-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground transition-transform hover:scale-[1.02]"
            >
              <Chrome className="size-4" /> See it on a live page
            </Link>
            <Link
              to="/app"
              className="rounded-full border border-border px-6 py-3 text-sm font-medium transition-colors hover:bg-accent"
            >
              Open the workspace
            </Link>
            <button
              onClick={() => setShowCmd(true)}
              className="flex items-center gap-2 rounded-full border border-border
                        px-6 py-3 text-sm font-medium hover:bg-accent"
            >
              <Command className="size-4" /> Try ⌘K
            </button>
          </div>
          <button
            onClick={download}
            className="mx-auto mt-5 flex items-center gap-2 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            <Download className="size-3.5" /> Download the unpacked MV3 build
          </button>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="grid gap-4 md:grid-cols-2">
          {[
            {
              to: "/extension" as const,
              label: "View one · In-page panel",
              body: "A 380px glass panel docked over any third-party site. Icon rail switches between timer, tasks, calendar, shield, notes, activity, ambience and integrations without leaving the article.",
            },
            {
              to: "/app" as const,
              label: "View two · Full workspace",
              body: "The same product, expanded. A Today canvas with timer, tasks, calendar and heatmap side by side, plus every page at full width.",
            },
            {
              to: undefined,
              onClick: () => setShowCmd(true),
              label: "View three · Command palette",
              body: "Press ⌘K from anywhere in the app to jump to any panel, start a timer, add a task, or change settings — without lifting your hands from the keyboard.",
            },
          ].map((v) => (
            <Link
              key={v.label}
              to={v.to}
              className="panel group flex flex-col justify-between gap-6 p-7 transition-colors hover:border-primary/60"
            >
              <div>
                <p className="text-[0.7rem] uppercase tracking-[0.2em] text-primary">{v.label}</p>
                <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{v.body}</p>
              </div>
              <span className="text-sm text-foreground group-hover:text-primary">Open →</span>
            </Link>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-10">
        <h2 className="text-3xl">Everything in one quiet surface</h2>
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
        <h2 className="text-3xl">Pricing</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Free forever for the core loop. Pro unlocks sync.
        </p>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {PRICING.map((p) => (
            <div
              key={p.name}
              className={`panel flex flex-col p-6 ${p.featured ? "border-primary/60 warm-wash" : ""}`}
            >
              <p className="text-sm text-muted-foreground">{p.name}</p>
              <p className="mt-2 text-display text-4xl">{p.price}</p>
              <p className="mt-1 text-xs text-muted-foreground">{p.line}</p>
              <ul className="mt-5 flex-1 space-y-2 text-sm">
                {p.items.map((i) => (
                  <li key={i} className="flex items-start gap-2">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-primary" />
                    <span className="text-muted-foreground">{i}</span>
                  </li>
                ))}
              </ul>
              <Link
                to="/app"
                className={`mt-6 rounded-full px-4 py-2.5 text-center text-sm font-medium transition-colors ${
                  p.featured
                    ? "bg-primary text-primary-foreground"
                    : "border border-border hover:bg-accent"
                }`}
              >
                Start free
              </Link>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 pb-20">
        <div className="panel p-7">
          <h2 className="text-2xl">Install the unpacked build</h2>
          <ol className="mt-4 grid gap-2 text-sm text-muted-foreground sm:grid-cols-2 lg:grid-cols-4">
            {[
              "Download and unzip the package.",
              "Open chrome://extensions in any Chromium browser.",
              "Turn on Developer mode, top right.",
              "Load unpacked, then select the folder.",
            ].map((s, i) => (
              <li key={s} className="rounded-lg border border-border/70 bg-surface px-3 py-3">
                <span className="text-primary">{i + 1}.</span> {s}
              </li>
            ))}
          </ol>
          <button
            onClick={download}
            className="mt-5 flex items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
          >
            <Download className="size-4" /> Download zhuoton-extension.zip
          </button>
        </div>
      </section>

      <footer className="border-t border-border/60 py-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-6 text-xs text-muted-foreground">
          <span>Zhuoton — local-first focus for the open web.</span>
          <div className="flex gap-4">
            <Link to="/extension" className="hover:text-foreground">
              Extension view
            </Link>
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