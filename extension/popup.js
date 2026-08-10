const APP_ORIGIN = "https://deepwork.lovable.app";
const timeEl = document.getElementById("time");
const modeEl = document.getElementById("mode");
const toggle = document.getElementById("toggle");
document.getElementById("open").href = `${APP_ORIGIN}/app`;

let state = null;

function fmt(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function render() {
  if (!state) return;
  const minutes =
    state.mode === "focus"
      ? state.focusMinutes
      : state.mode === "short"
        ? state.shortMinutes
        : state.longMinutes;
  const remaining = state.running && state.endsAt ? state.endsAt - Date.now() : minutes * 60000;
  timeEl.textContent = fmt(remaining);
  modeEl.textContent = state.mode;
  toggle.textContent = state.running ? "Pause" : "Start focus";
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
refresh();
