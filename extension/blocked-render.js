// Zhuoton blocked page — all markup/styles generated in JS
const COLORS = {
  bg: "#2B302A",
  surface: "#3D443B",
  text: "#E6E2DA",
  muted: "rgba(230,226,218,0.55)",
  primary: "#8A9A86",
  terra: "#C87A65",
};

const style = document.createElement("style");
style.textContent = `
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{height:100%}
  body{display:grid;place-items:center;background:${COLORS.bg};color:${COLORS.text};
    font-family:"Manrope",ui-sans-serif,system-ui,sans-serif;text-align:center;padding:2rem}
  h1{font-family:"Manrope",ui-sans-serif,system-ui,sans-serif;font-weight:400;font-size:34px;margin-bottom:12px;color:${COLORS.text}}
  p{color:${COLORS.muted};max-width:380px;line-height:1.6;margin:0 auto}
  .badge{display:inline-block;margin-top:20px;padding:6px 18px;border-radius:999px;
    background:${COLORS.surface};color:${COLORS.primary};font-size:13px;letter-spacing:.04em}
  .brand{font-family:"Momo Trust Sans",ui-sans-serif,system-ui,sans-serif;font-weight:600}
`;
document.head.appendChild(style);

const host = new URLSearchParams(location.search).get("host") || "This site";

const div = document.createElement("div");
div.innerHTML = `
  <h1 id="host">${host} is on your shield</h1>
  <p>You're inside a focus round. It reopens when the round ends.</p>
  <div class="badge"><span class="brand">Zhuoton</span> — stay in the round</div>
`;
document.body.appendChild(div);