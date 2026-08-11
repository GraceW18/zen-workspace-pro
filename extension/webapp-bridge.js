// Runs as a content script on the webapp's origin (zhuoton.app). Its only
// job is to forward chrome.tabs.sendMessage broadcasts from the extension's
// background worker into the page as a window 'message' event, and to
// forward page-side 'getState' requests back to the background.
//
// Why we need a content script at all:
//   chrome.storage.onChanged does not reliably fire in externally_connectable
//   web pages (the spec is muddy and behavior has shifted between Chrome
//   versions). The robust, version-stable pattern is: background calls
//   chrome.tabs.sendMessage(tabId, ...) -> content script receives it
//   here -> window.postMessage(...) -> webapp's bridge.subscribe() picks
//   it up via a 'message' event listener. Same shape, just relayed.
//
// This file is referenced from extension/manifest.json in the content_scripts
// array (added in this turn's walkthrough).
(function () {
  // Don't run in iframes — only the top frame of zhuoton.app / localhost
  // dev. Otherwise we'd double-deliver every broadcast.
  if (window.top !== window) return;
  // background -> page
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.source === "zhuoton-extension") {
      window.postMessage(
        { source: "zhuoton-extension", ...msg },
        window.location.origin,
      );
      sendResponse({ ok: true });
    }
    return false; // synchronous response
  });
  // page -> background (the webapp's useStore can ask for a fresh state
  // on demand, e.g. after the user comes back to the tab).
  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    if (!ev.data || ev.data.source !== "zhuoton-webapp") return;
    if (ev.data.type === "REQUEST_STATE") {
      chrome.runtime.sendMessage({ type: "GET_STATE" }, (response) => {
        window.postMessage(
          {
            source: "zhuoton-extension",
            type: "STATE_CHANGED",
            state: response,
          },
          window.location.origin,
        );
      });
    }
  });
})();