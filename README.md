# Zhuoton — focus companion for Chrome

A Chrome extension + web workspace for the things a Pomodoro app should
do but rarely does well: a calm, tunable timer; a site shield that
actually blocks during a round; tagged, estimated to-dos; a quiet
Google Calendar day view; a notes panel with a real export path
(**Markdown / HTML / TXT / CSV** local download, plus a one-way push
to **Anytype** via the desktop app's local API); a focus heatmap; and
a customisable ambience background. No accounts are required to use
the app — guest mode keeps everything local — and a Cloudflare-backed
account adds cross-device sync for activity history and settings.

> Originally bootstrapped in Lovable
> and exported here as a TanStack Start + Vite codebase so it can be
> extended, version-controlled, and deployed to Cloudflare Workers
> without going through the hosted editor.

**Live app:** https://zhuoton.wge1600.workers.dev

---

## Table of contents

- [What you get](#what-you-get)
- [Two UIs, one store](#two-uis-one-store)
- [Tech stack](#tech-stack)
- [Project layout](#project-layout)
- [Getting started (local dev)](#getting-started-local-dev)
- [Environment variables](#environment-variables)
- [Build & deploy](#build--deploy)
- [Chrome extension](#chrome-extension)
- [Integrations](#integrations)
  - [Google Calendar](#google-calendar)
  - [Anytype (notes export)](#anytype-notes-export)
  - [Notion (planned)](#notion-planned)
- [Notes: local export](#notes-local-export)
- [Auth model](#auth-model)
- [Data model](#data-model)
- [Database & migrations](#database--migrations)

---

## What you get

| Panel         | What it does |
|---------------|--------------|
| **Today**     | Glance view of the day — active timer, top tasks, next calendar event, recent notes. |
| **Timer**     | Pomodoro with focus / short / long modes, rounds counter, and a run history. |
| **Tasks**     | Tagged, estimated to-dos with a daily carryover. |
| **Calendar**  | Read-only Google Calendar day view, quieted down so it doesn't compete with the timer. |
| **Shield**    | Per-site block list with a 20s breathing interstitial ("soft") or full lockdown ("strict") that can't be bypassed mid-round. |
| **Notes**     | Markdown-first scratchpad with two export paths: a local file download (MD / HTML / TXT / CSV) and a one-way push to Anytype. |
| **Activity**  | Heatmap + weekly rhythm + streaks (account-only; resets each session in guest mode). |
| **Ambience**  | Background image / GIF picker with a per-user opacity. |
| **Connect**   | Google Calendar (OAuth), Anytype (4-digit-code local API handshake), Notion (internal-integration secret). |
| **Settings**  | Account (sign in / sign out / continue as guest), Pomodoro rhythm, and a "what persists where" cheat sheet. |

---

## Two UIs, one store

The product is a Chrome extension but every panel also exists in the
expanded web app. Both UIs are **the same React tree** rendered
through the same `FocusProvider`:

- **Extension popup** — `chrome-extension://<id>/popup.html` is a
  380×560 shell that iframes the webapp's `/extension` route.
  The iframe's top-level origin during OAuth is `chrome-extension://`,
  which Google's origin check rejects — so the popup's `popup.js`
  opens OAuth in a new top-level `chrome.windows.create` window where
  the top-level origin is the webapp origin and Google's check passes.
- **In-page panel** — visiting `/app` (or opening the extension while
  on a page that matches the manifest's `content_scripts.matches`)
  renders the same `ExtensionPanel` component, sized to the popup's
  380×560 frame so layouts don't drift.
- **Full workspace** — `/app` is the same panel inside a wide layout
  with the full nav, a command palette, and a dedicated Today view.

The single `FocusProvider` lives in `src/lib/focus-store.tsx` and
hydrates from `chrome.storage.local` (when the extension is present)
or `localStorage` (web-only fallback). All mutations go through the
same reducer-style setters so the popup and the workspace tab are
always reading and writing the same state.

---

## Tech stack

- **Framework:** [TanStack Start](https://tanstack.com/start) on Vite
  (file-based routing under `src/routes/`, server functions in
  `src/server/*.functions.ts`).
- **UI:** React 19, Tailwind v4 (`@tailwindcss/vite`), the
  shadcn/ui-style primitives in `src/components/ui/`.
- **Data:** TanStack Query for the React side, Cloudflare D1 (SQLite)
  for server-persisted data, KV for OAuth state. Drizzle ORM for
  schema + migrations (`drizzle/`).
- **Auth:** Email + password (argon2id) and Google OAuth (openid +
  profile + email, identity-only). Session cookie is HMAC-signed with
  `SESSION_SECRET`; CSRF state is PKCE-bound.
- **Extension:** Manifest V3, service worker background, content
  scripts, declarativeNetRequest for the shield. The webapp reaches
  extension-only APIs (chrome.identity, chrome.storage) via a
  window-message bridge that the content script relays to the
  background service worker.
- **Tooling:** Bun (lockfile), Wrangler 4 (deploy), Vite 6, TypeScript
  5.6.

---

## Project layout

```
zen-workspace-pro/
├── extension/                   # Chrome extension MV3 bundle
│   ├── manifest.json            # Permissions, OAuth, content_scripts
│   ├── background.js            # Service worker: timer, shield, identity cache, Anytype bridge
│   ├── webapp-bridge.js         # Content script: page <-> background relay
│   ├── popup.html / popup.js    # 380x560 shell that iframes /extension
│   ├── blocked.html             # Site-shield interstitial
│   ├── config.js                # Shared APP_ORIGIN (must match wrangler.toml)
│   ├── lib/shared-types.js      # JSDoc typedefs shared with the webapp
│   └── icons/                   # 16/32/48/128 PNGs
├── src/
│   ├── routes/                  # TanStack Start file routes
│   │   ├── __root.tsx           # App shell + QueryClientProvider + FocusProvider
│   │   ├── index.tsx            # Marketing landing page
│   │   ├── app.tsx              # Full web workspace
│   │   ├── extension.tsx        # The 380x560 panel route (iframed by popup)
│   │   └── api/
│   │       └── oauth/{google,microsoft}/{index,callback}.ts
│   ├── components/
│   │   ├── ExtensionPanel.tsx   # The 380x560 panel UI used by both UIs
│   │   ├── CommandPalette.tsx   # ⌘K palette
│   │   ├── PanelFor.tsx         # Switch over PageId -> panel component
│   │   ├── pages.ts             # PAGES + EXTENSION_PAGES (sidebar nav)
│   │   └── panels/              # The 10 panel implementations
│   ├── lib/
│   │   ├── focus-store.tsx      # The single React store for everything
│   │   ├── app-store.ts         # chrome.storage.local / localStorage persistence
│   │   ├── timer-store.ts       # Timer-only slice (independent key)
│   │   ├── shared-types.ts      # Mirror of extension/lib/shared-types.js
│   │   ├── anytype-bridge.ts    # Page-side wrapper for the Anytype local API
│   ├── notion-bridge.ts     # Page-side wrapper for the Notion REST API
│   │   ├── notes-export.ts      # toMarkdown / toHtml / toTxt / toCsv + download
│   │   ├── google-calendar.ts   # OAuth + read-only calendar fetch
│   │   └── utils.ts             # cn() etc.
│   ├── server/                  # *.server.ts / *.functions.ts — server only
│   │   ├── auth.functions.ts    # signIn, signUp, signOut, getCurrentUser
│   │   ├── oauth.functions.ts   # Google + Microsoft OAuth handlers
│   │   ├── session.server.ts    # Cookie + KV-backed OAuth state
│   │   ├── crypto-helpers.server.ts
│   │   ├── db.ts                # Drizzle client (D1 binding)
│   │   ├── schemas.ts           # Zod input schemas
│   │   ├── sync.functions.ts    # Per-user pull/push of app state
│   │   ├── env.ts               # Per-request env reader
│   │   ├── rate-limit.ts        # In-isolate token bucket
│   │   ├── auth-middleware.ts
│   │   └── cloudflare-context.ts
│   ├── hooks/, assets/, styles.css
│   ├── routeTree.gen.ts         # AUTO-GENERATED — do not edit
│   ├── router.tsx
│   ├── worker.ts                # Cloudflare Workers fetch entry
│   └── start.ts                 # Local Node server entry
├── drizzle/                     # SQL migrations
├── public/, scripts/
├── wrangler.toml
├── vite.config.ts
├── package.json
└── README.md
```

---

## Getting started (local dev)

Prefer working locally? You need Node.js 20+ and npm.

```sh
git clone https://github.com/GraceW18/zen-workspace-pro.git
cd zen-workspace-pro
npm install
npm run dev
```

`npm run dev` boots Vite on `http://localhost:5173` against a
local-dev D1. To bring the local DB up:

```sh
npm run db:dev
```

This runs `scripts/install-dev-db.ts`, which creates the SQLite
file, applies migrations, and seeds the schema. Re-run it any
time you pull a new migration.

Type-check the whole tree without emitting:

```sh
npm run typecheck
```

---

## Environment variables

Secrets go in `.dev.vars` (gitignored) for local dev and into
`wrangler secret put <NAME>` for production.

| Var | Required | What for |
|-----|----------|----------|
| `SESSION_SECRET` | yes | HMAC key for session cookies. 32+ random bytes. |
| `COOKIE_SECURE` | yes | `"true"` in prod (HTTPS), `"false"` for local dev (HTTP). |
| `GOOGLE_OAUTH_CLIENT_ID` | yes | Google OAuth client. Must be added as an authorized JS origin and redirect URI for `http://localhost:5173`. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | yes | Google OAuth client secret. |
| `GOOGLE_OAUTH_REDIRECT_URI` | yes | Must end with `/api/oauth/google/callback`. The exact origin also has to be in the manifest's `content_scripts.matches` and `externally_connectable.matches`. |
| `APP_ORIGIN` | yes (extension) | Defined in `extension/config.js`. **Must match `wrangler.toml`'s `APP_ORIGIN` exactly** (scheme + host, no trailing slash). Mismatch = "couldn't check session" in the popup while `/app` works fine. |
| Microsoft OAuth | not yet | The Microsoft button is visible in the UI but the wiring lands in a follow-up. The callback route already exists at `/api/oauth/microsoft/callback` so the redirect URI can be pre-registered. |

`extension/config.js` is intentionally a checked-in file (not a
secret) — it's the *origin* the extension points at, not a
credential. The OAuth client id/secret live in `.dev.vars` /
worker secrets.

---

## Build & deploy

```sh
npm run build        # Vite SSR build -> dist/{client,server}
npm run start        # node .output/server/index.mjs  (local prod)
npm run deploy       # build + wrangler deploy
```

The Cloudflare Worker is configured by `wrangler.toml` (D1 binding,
KV namespace, compatibility date, Node compat flag). Secrets are set
out-of-band via `wrangler secret put <NAME>` — they never appear in
`wrangler tail`.

---

## Chrome extension

The extension lives in `extension/`. It does not have a build step
of its own — the files are loaded as-is by Chrome.

To load it as an unpacked extension during development:

1. `chrome://extensions` → enable Developer mode.
2. "Load unpacked" → pick the `extension/` directory.
3. Make sure `extension/config.js`'s `APP_ORIGIN` matches the origin
   you started the webapp on (e.g. `http://localhost:5173` for
   `npm run dev`).

Reload the extension any time you edit a file in `extension/` (the
service worker restarts on reload — no state carries over).

### Extension ↔ webapp contract

The contract between the two is the `Blocklist` / `TimerState` / `AppState`
shape in `src/lib/shared-types.ts` (and its JSDoc mirror in
`extension/lib/shared-types.js`). Both sides import from there so
adding a new field is a one-file change. See the long header comment
at the top of that file for the full rationale.

---

## Integrations

### Google Calendar

Read-only. The handshake is run by `chrome.identity.getAuthToken` in
the extension's background worker — the page posts a
`CONNECT_GOOGLE` window message, the content script relays it to
the background, the background calls `chrome.identity.getAuthToken`,
and the access token is mirrored back to the page as `<TYPE>_RESPONSE`.
The page never sees a refresh token — Chrome caches the access token
and refreshes it transparently.

### Anytype (notes export)

One-way push of notes only. Anytype has no cloud API; the desktop
app exposes a local HTTP API on `http://localhost:31009`. The webapp
can't reach that origin directly (different host), so the message
flow is:

```
NotesPanel "Push to anytype" click
  └─ anytype-bridge.ts: window.postMessage(ANYTYPE_CREATE_API_KEY, ...)
       └─ extension/webapp-bridge.js (content script, ISOLATED world)
            └─ extension/background.js (service worker)
                 └─ fetch http://localhost:31009/v1/spaces/:id/objects
                      └─ Anytype desktop app
```

Auth uses Anytype's 4-digit-code challenge:

1. The user clicks **Connect Anytype** in the Connect panel. The
   panel calls `requestChallenge("Zhuoton")` → background POSTs
   `/v1/auth/challenges` → returns a `challenge_id`.
2. Anytype shows a 4-digit code in the desktop app. The user types
   it into the inline form in the panel. The panel calls
   `createApiKey(challengeId, code)` → background POSTs
   `/v1/auth/api_keys` → returns a persistent `api_key`, which the
   background caches in `chrome.storage.local["anytypeApiKey"]`.
3. The panel calls `listSpaces()` and populates a space picker.
4. The user opens a note and clicks **Push to anytype** — the panel
   calls `createObject(spaceId, { name, body })` → background POSTs
   `/v1/spaces/:id/objects` with `{ name, body, type_key: "page" }`.

Disconnect drops the cached key locally (Anytype has no token-revoke
endpoint; the key stops being usable when the user logs out of
Anytype or deletes the key from Anytype's API settings).

Setup (one time per machine):
1. Open the Anytype desktop app.
2. Settings → My Identity → Local API → Enable.
3. Click "Generate API key" if one isn't already shown (not used by
   this app — the 4-digit code flow generates a new key).
4. In the Zhuoton Connect panel, click **Connect Anytype**, type
   the 4 digits Anytype shows, pick a destination space.

Error states the user might see:
- *Can't reach Anytype* — the Anytype desktop app isn't running.
- *Extension bridge isn't loaded* — the app was opened in a tab the
  extension's content script doesn't match. Open the app from the
  extension popup, or from a host listed in `manifest.json`'s
  `content_scripts.matches`.
- *Anytype rejected the connection* — the cached key was invalidated
  (the user logged out of Anytype). Disconnect and reconnect.

### Notion (notes export)

One-way push of notes only. Notion has two integration shapes and
we picked the simpler one:

- **Public OAuth** — for distributing to other people's
  workspaces. Needs a redirect URI, a client secret, a published
  integration. Overkill for a personal focus tool.
- **Internal integration** — purpose-built for a single user /
  single workspace. The user creates one at
  [notion.so/profile/integrations](https://www.notion.so/profile/integrations),
  copies the "Internal Integration Secret" (starts with
  `secret_…` or `ntn_…`), and shares target pages/databases with
  that integration. The secret is the auth — no OAuth dance, no
  callback URL, no client secret.

This module implements the internal-integration flow. The user
pastes the secret in the Connect panel, we validate it via
`GET /v1/users/me`, then list the pages the integration can see
via `POST /v1/search` (filtered to `object: "page"`, sorted by
`last_edited_time` descending). Push to Notion from the Notes
panel hits `POST /v1/pages` with the picked parent + a markdown
body converted to Notion blocks via `notion-bridge.ts`'s
`markdownToBlocks` helper.

Setup (one time):
1. Open [notion.so/profile/integrations](https://www.notion.so/profile/integrations).
2. Click **+ New integration** → name it "Zhuoton" → set the
   capabilities to "Read content" + "Update content" + "Insert
   content" (we use all three). No OAuth redirect URL needed.
3. Copy the **Internal Integration Secret**.
4. In Notion, open each page you want to push notes into, click
   ••• → **Connections** → add the new integration. (Notion
   only lets an integration see pages that have explicitly
   been shared with it — there's no workspace-wide read.)
5. In the Zhuoton Connect panel: switch provider to Notion →
   **Connect Notion** → paste the secret → **Validate & list
   pages** → pick a destination page from the dropdown →
   **Connect**.

Where the token lives:
- `appState.integrations.vault.notionToken` in
  `chrome.storage.local` / `localStorage`. Plaintext on disk.
  This is the standard Notion-SDK pattern; the alternative
  (re-paste on every reload) is annoying enough to be a real
  adoption blocker. To rotate: revoke the integration in
  Notion's dashboard and paste a new secret — the Disconnect
  button clears the stored copy on its way out.
- The Disconnect flow drops both the page id and the secret.
  Users who want a "soft disconnect" (keep the secret, just
  stop pushing) can flip the provider toggle to Anytype.

Error states the user might see:
- *Notion rejected the secret* — the secret is wrong, expired,
  or the integration has been deleted. Check the integrations
  page.
- *Stored Notion secret was rejected* — the secret was rotated
  on the Notion side. Click Disconnect, paste the new one.
- *Notion is rate-limiting* — 3 requests/second per
  integration. Wait a moment and try again.
- *No pages shared with this integration* — the integration
  exists but no pages are shared with it. Share at least one
  page in Notion (••• → Connections), then refresh.

The body is converted to Notion blocks via a small, lossy
md→blocks converter (headings, paragraphs, lists, blockquotes,
fenced code, bold/italic/code/links, horizontal rules). Tables,
images, and task lists aren't supported in v1 — paste those by
hand. Each block is capped at 1900 chars to stay safely under
Notion's 2000-char rich_text item limit.

---

## Notes: local export

Independent of the Anytype push. Open a note → click **Download** in
the note footer → pick a format:

| Format | File | What you get |
|--------|------|--------------|
| Markdown | `.md` | The note as `# title` + raw body. Round-trips into Anytype, Notion, Obsidian, Bear, etc. |
| HTML | `.html` | A standalone HTML page (inline styles, no external assets). |
| TXT | `.txt` | Title + a divider + the body with common markdown noise stripped. |
| CSV | `.csv` | All notes, one row per note. Columns: `title, body, updatedAt, syncedTo`. RFC 4180 quoted; opens cleanly in Sheets and Excel. |

The conversion helpers (`toMarkdown`, `toHtml`, `toTxt`, `toCsv`) and
the `downloadNotes()` helper live in `src/lib/notes-export.ts` and
are pure — no React, no DOM. The NotesPanel wraps them in a small
popover that closes on outside click and on Escape.

---

## Auth model

Three modes (`AuthMode` in `src/lib/focus-store.tsx`):

- `checking` — initial mount, before `getCurrentUser` resolves.
- `anonymous` — no session, no identity stored. The app shows the
  sign-in screen.
- `guest` — local-only, "Continue as guest" path. Tasks, notes,
  settings, and background persist; activity history is session-only.
- `signed-in` — Cloudflare D1-backed identity with cross-device
  activity history and heatmap data.

Each mode is a separate `chrome.storage.local` slot
(`appState:user:<id>`, `appState:guest`, `appState:anon`) so a
previous user's data never leaks into the next session.

OAuth state lives in a KV namespace (`setOAuthStateCookie` /
`getOAuthStateCookie` in `src/server/session.server.ts`) keyed by a
random URL-safe token; the token is also set as an
`HttpOnly; SameSite=Lax` cookie. PKCE binds the verifier to the
state so a stolen code can't be redeemed.

---

## Data model

`drizzle/schema.ts` (regenerated by `drizzle-kit`) defines the
server-side tables. The webapp's `appState` is a single JSON blob
persisted per-identity — there are no per-field tables because the
schema is fluid and the read pattern is "give me everything for
this user". The extension's `timerState` is a separate slot with a
fixed schema so the service worker can read/write it without
hydrating the whole `appState`.

---

## Database & migrations

```sh
# Local dev DB
npm run db:dev

# Apply a new migration to the remote D1
npx wrangler d1 migrations apply <db-name>
```

Migrations live in `drizzle/` as raw SQL files. Schema changes go
through Drizzle's `drizzle-kit` (config in `drizzle.config.ts`) and
get hand-checked before commit — the deploy script doesn't run
migrations automatically.
