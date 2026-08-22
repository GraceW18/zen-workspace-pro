// Shared origin config for the extension.
//
// Loaded in three ways depending on context:
//   - popup.html      -> classic <script src="config.js">
//   - content scripts -> listed before content.js / webapp-bridge.js
//                        in the manifest's content_scripts array, so
//                        `APP_ORIGIN` is a global in that isolated world
//   - background.js   -> importScripts("config.js") (service worker)
//
// This MUST match wrangler.toml's `APP_ORIGIN` var exactly (scheme +
// host, no trailing slash) — that's the origin the session cookie is
// issued for. If this points anywhere else, the popup iframe loads a
// different origin than the one holding your session cookie, and every
// getCurrentUser() call inside the popup fails/returns "guest" even
// though the workspace tab is genuinely signed in. That mismatch was
// the root cause of the extension always showing "couldn't check
// session" while /app worked fine.
//
// To switch environments, change this single constant (and keep
// manifest.json's content_scripts/externally_connectable matches in
// sync — see the comment there).
var APP_ORIGIN = "https://zhuoton.application-web.workers.dev";