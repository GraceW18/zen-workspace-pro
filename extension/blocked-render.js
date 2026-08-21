// Zhuoton blocked page — full soft/strict interstitial
// Soft: 20-second breathing countdown with dismiss option
// Strict: no dismiss, round must end first

const COLORS = {
  bg: "#2B302A",
  surface: "#3D443B",
  surfaceAlt: "#444C41",
  text: "#E6E2DA",
  muted: "rgba(230,226,218,0.55)",
  mutedLow: "rgba(230,226,218,0.28)",
  primary: "#8A9A86",
  primaryDim: "rgba(138,154,134,0.18)",
  terra: "#C87A65",
  terraDim: "rgba(200,122,101,0.15)",
};

const params = new URLSearchParams(location.search);
let host = params.get("host") || "This site";
let strict = params.get("strict") === "1";

// ── Styles ────────────────────────────────────────────────────────────────────
const style = document.createElement("style");
style.textContent = `
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; }
  body {
    display: grid;
    place-items: center;
    background: ${COLORS.bg};
    color: ${COLORS.text};
    font-family: "Manrope", ui-sans-serif, system-ui, sans-serif;
    text-align: center;
    padding: 2rem;
    min-height: 100vh;
  }

  .card {
    max-width: 420px;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0;
  }

  /* Breathing ring */
  .ring-wrap {
    position: relative;
    width: 120px;
    height: 120px;
    margin-bottom: 28px;
  }
  .ring-bg {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 2px solid ${COLORS.surfaceAlt};
  }
  .ring-progress {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 2px solid transparent;
    border-top-color: ${COLORS.primary};
    transition: transform 1s linear;
    transform-origin: center;
  }
  .ring-inner {
    position: absolute;
    inset: 12px;
    border-radius: 50%;
    background: ${COLORS.surface};
    display: flex;
    align-items: center;
    justify-content: center;
    flex-direction: column;
    gap: 2px;
  }
  .ring-count {
    font-size: 28px;
    font-weight: 300;
    color: ${COLORS.text};
    letter-spacing: -0.03em;
    line-height: 1;
    font-variant-numeric: tabular-nums;
  }
  .ring-label-small {
    font-size: 10px;
    color: ${COLORS.muted};
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }

  /* Strict icon — shield */
  .shield-icon {
    width: 120px;
    height: 120px;
    margin-bottom: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    background: ${COLORS.surface};
    border: 2px solid ${COLORS.surfaceAlt};
  }
  .shield-icon svg {
    width: 48px;
    height: 48px;
    color: ${COLORS.primary};
  }

  h1 {
    font-size: 22px;
    font-weight: 500;
    color: ${COLORS.text};
    margin-bottom: 10px;
    line-height: 1.3;
  }
  h1 .host-name {
    color: ${COLORS.primary};
  }

  .sub {
    color: ${COLORS.muted};
    font-size: 14px;
    line-height: 1.6;
    max-width: 340px;
    margin-bottom: 28px;
  }

  /* Breathing animation on the host name for soft blocks */
  @keyframes breathe {
    0%, 100% { opacity: 0.7; }
    50% { opacity: 1; }
  }
  .breathe {
    animation: breathe 4s ease-in-out infinite;
  }

  /* SVG countdown ring */
  .svg-ring {
    position: absolute;
    inset: 0;
    width: 120px;
    height: 120px;
    transform: rotate(-90deg);
  }
  .svg-ring circle {
    fill: none;
    stroke-width: 2;
  }
  .svg-ring .track { stroke: ${COLORS.surfaceAlt}; }
  .svg-ring .progress {
    stroke: ${COLORS.primary};
    stroke-linecap: round;
    transition: stroke-dashoffset 1s linear;
  }

  /* Dismiss button */
  .dismiss-btn {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 22px;
    border-radius: 999px;
    border: 1.5px solid ${COLORS.primary};
    background: ${COLORS.primaryDim};
    color: ${COLORS.primary};
    font-size: 13px;
    font-family: inherit;
    cursor: pointer;
    transition: background 0.2s, transform 0.1s;
    margin-bottom: 20px;
  }
  .dismiss-btn:hover { background: rgba(138,154,134,0.28); transform: scale(1.02); }
  .dismiss-btn:active { transform: scale(0.98); }
  .dismiss-btn:disabled {
    opacity: 0.45;
    cursor: default;
    transform: none;
  }

  /* Back link */
  .back-link {
    font-size: 12px;
    color: ${COLORS.mutedLow};
    cursor: pointer;
    text-decoration: none;
    border: 0;
    background: transparent;
    padding: 0;
    font-family: inherit;
    transition: color 0.2s;
    margin-bottom: 32px;
  }
  .back-link:hover { color: ${COLORS.muted}; }

  /* Brand badge */
  .brand-badge {
    margin-top: 12px;
    padding: 5px 16px;
    border-radius: 999px;
    background: ${COLORS.surface};
    color: ${COLORS.primary};
    font-size: 12px;
    letter-spacing: 0.04em;
    opacity: 0.7;
  }
  .brand-name {
    font-weight: 600;
  }

  /* Strict label */
  .strict-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 12px;
    border-radius: 999px;
    background: ${COLORS.terraDim};
    color: ${COLORS.terra};
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-weight: 600;
    margin-bottom: 20px;
  }

  /* Soft progress bar at top */
  .progress-bar {
    position: fixed;
    top: 0; left: 0;
    height: 2px;
    background: ${COLORS.primary};
    transition: width 1s linear;
    opacity: 0.7;
  }
`;
document.head.appendChild(style);

// ── Markup ────────────────────────────────────────────────────────────────────
function renderBlockedPage() {
const TOTAL = 20; // seconds for soft block
let remaining = TOTAL;
let dismissed = false;

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const safeHost = escapeHtml(host);
const card = document.createElement("div");
card.className = "card";

if (strict) {
  // ── Strict block ────────────────────────────────────────────────────────────
  card.innerHTML = `
    <div class="shield-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
      </svg>
    </div>
    <div class="strict-badge">
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
      Strict mode
    </div>
    <h1>Blocked until your round ends</h1>
    <p class="sub">
      <strong class="breathe">${safeHost}</strong> is on your strict shield.
      It'll be available when the current focus round is finished.
    </p>
    <div class="brand-badge"><span class="brand-name">Zhuoton</span> — finish the round</div>
  `;
} else {
  // ── Soft block ──────────────────────────────────────────────────────────────
  const circumference = 2 * Math.PI * 52; // r=52 on 120px viewBox

  card.innerHTML = `
    <div class="ring-wrap" id="ring" role="timer" aria-label="Redirect countdown" aria-live="polite">
      <svg class="svg-ring" viewBox="0 0 120 120">
        <circle class="track" cx="60" cy="60" r="52"/>
        <circle class="progress" id="ring-arc" cx="60" cy="60" r="52"
          stroke-dasharray="${circumference}"
          stroke-dashoffset="0"/>
      </svg>
      <div class="ring-inner">
        <span class="ring-count" id="count">${TOTAL}</span>
        <span class="ring-label-small">sec</span>
      </div>
    </div>
    <h1>You're in a focus round</h1>
    <p class="sub">
      <strong class="breathe">${safeHost}</strong> is shielded right now.
      Take a breath — you can open it in <span id="sub-count">${TOTAL}</span> seconds,
      or go back and stay in the round.
    </p>
    <button class="dismiss-btn" id="dismiss-btn" disabled>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
      <span id="dismiss-label">Open anyway (${TOTAL}s)</span>
    </button>
    <button class="back-link" id="back-btn" type="button">← Go back instead</button>
    <div class="brand-badge"><span class="brand-name">Zhuoton</span> — stay in the round</div>
  `;

  // Progress bar at top
  const bar = document.createElement("div");
  bar.className = "progress-bar";
  bar.id = "progress-bar";
  bar.style.width = "100%";
  document.body.prepend(bar);

  function tick() {
    if (dismissed) return;
    remaining -= 1;

    // Update countdown text
    const countEl = document.getElementById("count");
    const subCountEl = document.getElementById("sub-count");
    const labelEl = document.getElementById("dismiss-label");
    const arcEl = document.getElementById("ring-arc");
    const barEl = document.getElementById("progress-bar");

    if (countEl) countEl.textContent = Math.max(remaining, 0);
    if (subCountEl) subCountEl.textContent = Math.max(remaining, 0);

    // Arc: progress goes from full circle to 0
    const fraction = remaining / TOTAL;
    if (arcEl) arcEl.style.strokeDashoffset = circumference * (1 - fraction);

    // Top bar shrinks
    if (barEl) barEl.style.width = (fraction * 100) + "%";

    if (remaining <= 0) {
      const btn = document.getElementById("dismiss-btn");
      if (btn) {
        btn.disabled = false;
        btn.style.borderColor = COLORS.terra;
        btn.style.background = COLORS.terraDim;
        btn.style.color = COLORS.terra;
      }
      if (labelEl) labelEl.textContent = "Open anyway";
      // Pulse the button
      if (arcEl) arcEl.style.stroke = COLORS.terra;
      return; // stop ticking
    }

    if (labelEl) labelEl.textContent = `Open anyway (${remaining}s)`;
  }

  // Start ticking
  const interval = setInterval(tick, 1000);

  // Wire up dismiss button
  setTimeout(() => {
    const btn = document.getElementById("dismiss-btn");
    if (btn) {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        btn.disabled = true;
        dismissed = true;
        clearInterval(interval);
        // The background adds a short, tab-scoped `allow` rule before it
        // navigates. Without that exception this navigation would immediately
        // hit the shield rule again and loop back to this page.
        chrome.runtime.sendMessage({ type: "OPEN_SOFT_BYPASS", host }, (result) => {
          if (chrome.runtime.lastError || !result?.ok) {
            dismissed = false;
            btn.disabled = false;
            console.error("[zhuoton/shield] soft bypass failed", {
              error: chrome.runtime.lastError?.message || result?.error,
            });
          }
        });
      });
    }
    const backBtn = document.getElementById("back-btn");
    backBtn?.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "GO_BACK_FROM_BLOCKED" }, (result) => {
        if (chrome.runtime.lastError || !result?.ok) history.back();
      });
    });
  }, 0);
}

document.body.appendChild(card);
}

// `extensionPath` redirects deliberately contain no query string. Ask the
// background which shield rule sent this tab here so soft/strict rendering and
// the displayed host still match the user's visible block list.
try {
  chrome.runtime.sendMessage({ type: "GET_BLOCKED_PAGE_CONTEXT" }, (context) => {
    if (!chrome.runtime.lastError && context) {
      host = context.host || host;
      strict = Boolean(context.strict);
      console.info("[zhuoton/shield] rendering blocked page", context);
    }
    renderBlockedPage();
  });
} catch {
  renderBlockedPage();
}
