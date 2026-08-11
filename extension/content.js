// Zhuoton in-page panel — injects a sandboxed iframe launcher.
// Styles are injected via JS so no content.css file is needed.
const APP_ORIGIN = "https://zhuoton.app"; // update to your production URL

const COLORS = {
  bg: "#2B302A",
  primary: "#8A9A86",
  border: "rgba(230,226,218,0.14)",
};

// Inject styles into a <style> tag on the host page
const styleEl = document.createElement("style");
styleEl.textContent = `
  .zhuoton-launcher {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 2147483646;
    width: 44px;
    height: 44px;
    border-radius: 999px;
    border: 1px solid ${COLORS.border};
    background: ${COLORS.bg};
    color: ${COLORS.primary};
    font-size: 18px;
    cursor: pointer;
    box-shadow: 0 12px 30px rgba(0,0,0,0.4);
  }
  .zhuoton-frame {
    position: fixed;
    right: 20px;
    bottom: 76px;
    z-index: 2147483647;
    width: 380px;
    height: 560px;
    border: 0;
    border-radius: 18px;
    color-scheme: dark;
    box-shadow: 0 24px 60px rgba(0,0,0,0.55);
  }
`;
document.head.appendChild(styleEl);

const launcher = document.createElement("button");
launcher.className = "zhuoton-launcher";
launcher.textContent = "◍";
launcher.title = "Zhuoton";

const frame = document.createElement("iframe");
frame.className = "zhuoton-frame";
frame.src = `${APP_ORIGIN}/extension?embed=1`;
frame.style.display = "none";

launcher.addEventListener("click", () => {
  frame.style.display = frame.style.display !== "none" ? "none" : "block";
});

function mount() {
  document.documentElement.appendChild(frame);
  document.documentElement.appendChild(launcher);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mount);
} else {
  mount();
}