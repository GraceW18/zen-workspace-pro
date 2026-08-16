// Runs as a content script on the webapp's origin (zhuoton.app). It does
// three things:
//   1. Forwards chrome.tabs.sendMessage broadcasts from the background
//      worker into the page as a window 'message' event.
//   2. Forwards page-side 'REQUEST_STATE' requests back to the background.
//   3. (NEW) Forwards OAuth requests (chrome.identity.getAuthToken /
//      removeCachedAuthToken / clearAllCachedAuthTokens) from the page to
//      the background, and relays the response back. This is what lets
//      the React panel's "Connect Google Calendar" button (and the
//      sign-out cache-clear call) actually work — chrome.identity is not
//      available in the page's main world or in the content script itself,
//      only in the extension's background / popup / options pages. The
//      background is the only place in the extension that can call it.
//
// Why we need a content script at all (for #1):
//   chrome.storage.onChanged does not reliably fire in externally_connectable
//   web pages (the spec is muddy and behavior has shifted between Chrome
//   versions). The robust, version-stable pattern is: background calls
//   chrome.tabs.sendMessage(tabId, ...) -> content script receives it
//   here -> window.postMessage(...) -> webapp's bridge.subscribe() picks
//   it up via a 'message' event listener. Same shape, just relayed.
//
// This file is referenced from extension/manifest.json in the content_scripts
// array.
(function () {
  // We deliberately do NOT bail out of iframes. The bridge is needed in
  // two iframe situations:
  //   - the extension popup's <iframe src=".../extension?popup=1"> — the
  //     popup.html is the top frame (chrome-extension://...) and doesn't
  //     match our content_scripts.matches, so the iframe is the only
  //     place the bridge can run to make OAuth work in the popup.
  //   - the webapp being embedded on a third-party page (rare, but
  //     matches our content_scripts.matches anyway) — the embedded
  //     webapp's window.postMessage calls are local to that iframe's
  //     window, so they can't leak into the embedder's window.
  // The original "double-delivery" concern was a misread: each frame's
  // window.postMessage targets its own window, so there's no cross-frame
  // duplication.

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

  // Message types the page can ask the background to perform on its
  // behalf. Each one is forwarded to chrome.runtime.sendMessage and the
  // response is mirrored back to the page as <TYPE>_RESPONSE with the
  // original requestId so the page can correlate.
  const RELAYED_TO_BG = new Set([
    "REQUEST_STATE",
    "CONNECT_GOOGLE",
    "GET_SILENT_TOKEN",
    "DISCONNECT_GOOGLE",
    "CLEAR_IDENTITY_CACHE",
  ]);

  // page -> background
  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    if (!ev.data || ev.data.source !== "zhuoton-webapp") return;
    if (!RELAYED_TO_BG.has(ev.data.type)) return;

    const { source: _src, type, requestId, ...payload } = ev.data;
    chrome.runtime.sendMessage({ type, ...payload }, (response) => {
      // chrome.runtime.sendMessage reports runtime errors via
      // chrome.runtime.lastError instead of an { ok: false } payload, so
      // we have to check both shapes.
      const errMsg = chrome.runtime.lastError?.message;
      window.postMessage(
        {
          source: "zhuoton-extension",
          type: type + "_RESPONSE",
          requestId,
          ...(response || {}),
          ...(errMsg ? { ok: false, error: errMsg } : {}),
        },
        window.location.origin,
      );
    });
  });
})();