// Zhuoton popup — all markup and styles generated in JS, no authored HTML/CSS files
const COLORS = {
  primary: "#8A9A86",
  terra: "#C87A65",
};

const APP_ORIGIN = "https://zhuoton.app"; // update to your production URL

const timeEl = document.getElementById("time");
const modeEl = document.getElementById("mode");
const toggle = document.getElementById("toggle");
const reset = document.getElementById("reset");
const open = document.getElementById("open");
const errorEl = document.getElementById("error");

let state = null;
async function refresh() {
  try {
    clearError();
    const got = await chrome.runtime.sendMessage({ type: "GET_STATE" });
    if (!got) {
      throw new Error("Background worker returned no state — is the extension loaded?");
    }
    state = got;
    render();
  } catch (err) {
    showError(`Could not read state: ${err && err.message ? err.message : String(err)}`);
  }
}
toggle.addEventListener("click", async () => {
  try {
    const type = state?.running ? "STOP" : "START";
    state = await chrome.runtime.sendMessage({ type });
    render();
  } catch (err) {
    showError(`${state?.running ? "Stop" : "Start"} failed: ${err && err.message ? err.message : err}`);
  }
});
if (reset) {
  reset.addEventListener("click", async () => {
    try {
      state = await chrome.runtime.sendMessage({ type: "STOP" });
      render();
    } catch (err) {
      showError(`Reset failed: ${err && err.message ? err.message : err}`);
    }
  });
}
if (open) {
  open.href = `${APP_ORIGIN}/app`;
}
// FEATURE #2 — cross-surface subscription. When the webapp changes
// settings (focusMinutes, blockDuringFocusOnly, etc.) or writes a new
// history entry, this listener fires and the popup re-renders.
if (chrome?.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.timerState || changes.appState) {
      refresh();
    }
  });
}
setInterval(render, 1000);
refresh();