// Zhuoton popup — all markup and styles generated in JS, no authored HTML/CSS files
const COLORS = {
  bg: "#2B302A",
  surface: "#3D443B",
  text: "#E6E2DA",
  muted: "rgba(230,226,218,0.55)",
  primary: "#8A9A86",
  terra: "#C87A65",
};

const APP_ORIGIN = "https://zhuoton.app"; // update to your production URL

// Inject styles
const style = document.createElement("style");
style.textContent = `
  *{box-sizing:border-box;margin:0;padding:0}
  body{width:320px;font-family:ui-sans-serif,system-ui,sans-serif;background:${COLORS.bg};color:${COLORS.text}}
  .wrap{padding:18px;text-align:center}
  .muted{color:${COLORS.muted};font-size:12px;letter-spacing:.04em;text-transform:uppercase;margin-bottom:6px}
  .time{font-size:44px;font-variant-numeric:tabular-nums;margin:8px 0 4px;color:${COLORS.text}}
  button{display:inline-block;margin-top:12px;padding:9px 20px;border-radius:999px;border:0;
    background:${COLORS.primary};color:#1e241d;font-weight:600;font-size:13px;cursor:pointer}
  button:hover{opacity:.9}
  a.link{display:block;margin-top:10px;color:${COLORS.muted};font-size:12px;text-decoration:none}
  a.link:hover{color:${COLORS.text}}
`;
document.head.appendChild(style);

// Build DOM
const wrap = document.createElement("div");
wrap.className = "wrap";
wrap.innerHTML = `
  <div class="muted" id="mode">focus</div>
  <div class="time" id="time">25:00</div>
  <button id="toggle">Start focus</button>
  <a class="link" id="open" href="${APP_ORIGIN}/app" target="_blank">Open full workspace →</a>
`;
document.body.appendChild(wrap);

// Runtime logic (same as original popup.js)
const timeEl = document.getElementById("time");
const modeEl = document.getElementById("mode");
const toggle = document.getElementById("toggle");

let state = null;
function fmt(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
function render() {
  if (!state) return;
  const minutes = state.mode === "focus" ? state.focusMinutes
    : state.mode === "short" ? state.shortMinutes : state.longMinutes;
  const remaining = state.running && state.endsAt ? state.endsAt - Date.now() : minutes * 60000;
  timeEl.textContent = fmt(remaining);
  modeEl.textContent = state.mode;
  toggle.textContent = state.running ? "Pause" : "Start focus";
  // terra color during break
  toggle.style.background = state.mode !== "focus" ? COLORS.terra : COLORS.primary;
}
async function refresh() {
  state = await chrome.runtime.sendMessage({ type: "GET_STATE" });
  render();
}
toggle.addEventListener("click", async () => {
  state = await chrome.runtime.sendMessage({ type: state?.running ? "STOP" : "START" });
  render();
});
setInterval(render, 1000);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.timerState || changes.appState) {
    refresh();
  }
});
refresh();