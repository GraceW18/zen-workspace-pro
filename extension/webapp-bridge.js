// This content script runs only on Zhuoton, including the popup iframe.
(() => {
  if (location.origin !== APP_ORIGIN) return;
  const allowed = new Set(["AUTH_CHANGED", "SYNC_SHIELD", "CALENDAR", "CLEAR_IDENTITY_CACHE"]);
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== APP_ORIGIN) return;
    const data = event.data;
    if (data?.source !== "zhuoton-webapp") return;
    const { type, requestId } = data;
    const reply = (result) => window.postMessage({
      ...result, source: "zhuoton-extension", type: type + "_RESPONSE", requestId,
    }, APP_ORIGIN);
    if (type === "REQUEST_STATE") return reply({ ok: true });
    if (!allowed.has(type)) return;
    chrome.runtime.sendMessage({
      type, mode: data.mode, userId: data.userId,
      shieldState: data.shieldState, operation: data.operation, args: data.args,
    }).then(reply, () => reply({ ok: false, error: "Reload Zhuoton and try again." }));
  });
})();
