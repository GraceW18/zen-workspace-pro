// Injects the Deepwork panel (the in-page view) as a sandboxed iframe launcher.
const APP_ORIGIN = "https://deepwork.lovable.app";

const launcher = document.createElement("button");
launcher.className = "deepwork-launcher";
launcher.textContent = "◍";
launcher.title = "Deepwork";

const frame = document.createElement("iframe");
frame.className = "deepwork-frame";
frame.src = `${APP_ORIGIN}/extension?embed=1`;
frame.style.display = "none";

launcher.addEventListener("click", () => {
  const open = frame.style.display !== "none";
  frame.style.display = open ? "none" : "block";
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
