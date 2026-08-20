// Runs as a content script on the webapp's origin (zhuoton.app). It does
// four things:
//   1. Forwards chrome.tabs.sendMessage broadcasts from the background
//      worker into the page as a window 'message' event.
//   2. Forwards page-side 'REQUEST_STATE' requests back to the background.
//   3. Forwards OAuth requests (chrome.identity.getAuthToken /
//      removeCachedAuthToken / clearAllCachedAuthTokens) from the page to
//      the background, and relays the response back.
//   4. (NEW) Forwards the page's AUTH_CHANGED message to the background
//      so the background's storage layer can re-key by user id. Without
//      this, the background's chrome.storage.local cache would keep
//      showing the previous user's notes/tasks to whichever tab the
//      extension's popup happens to point at next.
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
  //
  // AUTH_CHANGED is the new one: the page tells the background "the
  // active identity is now {mode, userId}" so the background can swap
  // to the right chrome.storage.local slot. We forward it like any
  // other relayed-to-bg message.
  const RELAYED_TO_BG = new Set([
    "REQUEST_STATE",
    "CONNECT_GOOGLE",
    "GET_SILENT_TOKEN",
    "DISCONNECT_GOOGLE",
    "CLEAR_IDENTITY_CACHE",
    "AUTH_CHANGED",
    // Anytype bridge — the page's anytype-bridge.ts posts these
    // and the background's handlers do the actual localhost:31009
    // fetch (the only context that has the host permission). Each
    // request is correlated back via <TYPE>_RESPONSE + requestId,
    // same shape as the Google-OAuth ones above.
    "ANYTYPE_CHALLENGE",
    "ANYTYPE_CREATE_API_KEY",
    "ANYTYPE_API_CALL",
    "ANYTYPE_DISCONNECT",
  ]);
  // page -> background.
  // NOTE: do NOT gate on `ev.source !== window` here. In Manifest V3 the
  // content script runs in the ISOLATED world, so its `window` is a
  // separate object from the page's MAIN-world window. `ev.source`
  // (the page's window) will never `===` the isolated `window`, which
  // meant the previous check rejected every single page->bg message.
  // The `ev.data.source === "zhuoton-webapp"` guard below already
  // filters out anything that isn't from our webapp, so the source
  // identity check is redundant here.
  window.addEventListener("message", (ev) => {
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