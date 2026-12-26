![Zhuoton — focus companion for Chrome](docs/zhuoton-banner.svg)

A Chrome extension + web workspace for the things a Pomodoro app should
do but rarely does well: a calm, tunable timer; a site shield that
actually blocks during a round; tagged, estimated to-dos; a simple, integrated
Google Calendar day view; a notes panel; a focus heatmap; and
a customisable ambience background. No accounts are required to use
the app — guest mode keeps everything local — and a Cloudflare-backed
account adds cross-device sync for activity history and settings.

**Live app:** https://zhuoton.application-web.workers.dev

---

## Table of contents

- [What you get](#what-you-get)
- [Chrome extension](#chrome-extension)
- [Install it (no build required)](#install-it-no-build-required)
---

## What you get

| Panel         | What it does |
|---------------|--------------|
| **Today**     | Glance view of the day — active timer, top tasks, next calendar event, recent notes. |
| **Timer**     | Pomodoro with focus / short / long modes, rounds counter, and a run history. |
| **Tasks**     | Tagged, estimated to-dos with a daily carryover. |
| **Calendar**  | Read-only Google Calendar day view, quieted down so it doesn't compete with the timer. |
| **Shield**    | Per-site block list with a 20s breathing interstitial ("soft") or full lockdown ("strict") that can't be bypassed mid-round. |
| **Notes**     | Markdown-first scratchpad with local file download (MD / HTML / TXT / CSV). |
| **Activity**  | Heatmap + weekly rhythm + streaks (account-only; resets each session in guest mode). |
| **Ambience**  | Background image / GIF picker with a per-user opacity. |
| **Connect**   | Google Calendar (OAuth). |
| **Settings**  | Account (sign in / sign out / continue as guest), Pomodoro rhythm, and a "what persists where" cheat sheet. |

---

## Chrome extension

Zhuoton isn't published on the Chrome Web Store. Instead, it's distributed as a plain unpacked extension, installed with Chrome's built-in Developer mode.

### Install it (no build required)

1. Grab the latest `zhuoton-extension.zip` from the [Releases page](https://github.com/GraceW18/zen-workspace-pro/releases). It's pre-built, so you don't need to clone the repo or run anything.

2. Unzip it. You should end up with a folder (e.g. `extension/` ) containing `manifest.json` at the top leve.

3. In Chrome, go to `chrome://extensions` .

4. Toggle **Developer mode** on the top-right corner.

5. Click **Load unpacked** and select the unzipped folder.

That's it! Zhuoton's icon should now show up in your toolbar. Pin it for easier access.

**Updating:** when a new release comes out, download the new zip, unzip it over the old folder (or a fresh one), then go back to `chrome://extensions` and click the refresh icon on Zhuoton's card. Chrome doesn't auto-update unpacked extensions, so this is a manual step each time.

The extension lives in `extension/`. It does not have a build step of its own (the files are loaded as-is by Chrome).
