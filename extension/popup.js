// Runs in the extension popup. Wires the iframe + the "open full
// workspace" link to the right origin (read from config.js, which
// is loaded as a classic <script> right before this file).
(function () {
  // APP_ORIGIN is a global injected by config.js. The fallback is
  // only here so a missing config.js still surfaces a useful error
  // instead of silently breaking.
  const origin =
    (typeof window !== "undefined" && window.APP_ORIGIN) ||
    "http://localhost:5173";

  const app = document.getElementById("app");
  const open = document.getElementById("open");

  if (app) {
    // ?popup=1 tells the /extension route to render ONLY the ExtensionPanel —
    // no fake browser chrome, no article background, no demo wrapper.
    app.src = `${origin}/extension?popup=1`;

    // If the iframe can't load (dev server down, wrong port, etc.),
    // show a friendly hint instead of a blank popup.
    app.addEventListener("error", () => {
      const err = document.createElement("div");
      err.className = "error";
      err.textContent = `Couldn't reach ${origin}. Is the dev server running?`;
      app.replaceWith(err);
    });
  }

  if (open) open.href = `${origin}/app`;
})();