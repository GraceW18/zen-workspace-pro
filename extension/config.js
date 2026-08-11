// Shared origin config for the extension.
//
// Loaded in three ways depending on context:
//   - popup.html      -> classic <script src="config.js">
//   - content scripts -> listed before content.js / webapp-bridge.js
//                        in the manifest's content_scripts array, so
//                        `APP_ORIGIN` is a global in that isolated world
//   - background.js   -> importScripts("config.js") (service worker)
//
// To switch from dev to production, change this single constant
// (and update the match patterns in manifest.json when move off
// localhost for good).
var APP_ORIGIN = "http://localhost:5173";
