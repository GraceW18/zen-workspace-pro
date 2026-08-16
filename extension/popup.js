// popup.js
// Loaded by popup.html. Two responsibilities:
//
//   1. Set the iframe src from APP_ORIGIN (defined in config.js,
//      which must load first per popup.html's script order).
//
//   2. Bridge OAuth out of the iframe and into a NEW top-level
//      browser window. Doing OAuth inside the iframe fails because
//      Google's origin check sees chrome-extension:// as the top-
//      level origin and returns 403 before the account picker.
//      Opening the OAuth URL in a new top-level window puts the
//      request back into a first-party context (top-level origin
//      becomes https://zhuoton.wge1600.workers.dev), so Google is
//      happy.
//
// The iframe signals "user clicked Google sign-in" by sending
//   { source: 'zhuoton-webapp', type: 'GOOGLE_SIGN_IN' }
// via window.parent.postMessage. We open the OAuth URL, track the
// window's id, and when the user finishes (or closes) that window,
// we post back
//   { source: 'zhuoton-extension', type: 'OAUTH_FINISHED' }
// to the iframe so it can refresh its auth state. The session
// cookie is on https://zhuoton.wge1600.workers.dev, so the iframe
// picks it up the moment it reloads.

(function () {
  // APP_ORIGIN is provided by config.js (must be loaded before this
  // file per popup.html's script order). Fall back to the production
  // origin if config.js is ever missing — localhost is only useful
  // when a local dev server is actually running, and pointing at a
  // dead localhost is exactly the "blank iframe" bug we just hit.
  const APP_ORIGIN =
    (typeof window.APP_ORIGIN !== 'undefined' && window.APP_ORIGIN) ||
    'https://zhuoton.wge1600.workers.dev'

  const iframe = document.getElementById('app')
  if (!iframe) return

  // (1) Point the iframe at the webapp's /extension route. The
  // `?popup=1` flag is what webapp-bridge.js uses to know it's
  // running inside the popup iframe (vs an in-page panel).
  iframe.src = APP_ORIGIN + '/extension?popup=1'

  // Track the OAuth window so we can detect when the user finishes
  // (or abandons) the flow and tell the iframe to refresh.
  let oauthWindowId = null

  function notifyIframeFinished() {
    try {
      iframe.contentWindow?.postMessage(
        { source: 'zhuoton-extension', type: 'OAUTH_FINISHED' },
        APP_ORIGIN,
      )
    } catch {
      // iframe may have navigated away — ignore
    }
  }

  // chrome.windows.onRemoved is the standard signal for "the user
  // closed the OAuth window". We only react if the closed window
  // is the one we opened.
  if (
    typeof chrome !== 'undefined' &&
    chrome.windows &&
    chrome.windows.onRemoved
  ) {
    chrome.windows.onRemoved.addListener((windowId) => {
      if (windowId === oauthWindowId) {
        oauthWindowId = null
        notifyIframeFinished()
      }
    })
  }

  // (2) Listen for OAuth requests from the iframe.
  window.addEventListener('message', (e) => {
    // Only accept messages from our iframe, from the expected origin.
    if (e.source !== iframe.contentWindow) return
    if (e.origin !== APP_ORIGIN) return
    if (!e.data || e.data.source !== 'zhuoton-webapp') return

    if (e.data.type === 'GOOGLE_SIGN_IN') {
      const oauthUrl = APP_ORIGIN + '/api/oauth/google'
      if (
        typeof chrome !== 'undefined' &&
        chrome.windows &&
        chrome.windows.create
      ) {
        // Preferred: a real new top-level window with a fixed size
        // that matches Google's auth-page proportions. focused:true
        // makes sure the user sees the picker immediately, not
        // whatever window was on top of the stack.
        chrome.windows.create(
          {
            url: oauthUrl,
            type: 'normal',
            width: 520,
            height: 720,
            focused: true,
          },
          (win) => {
            if (win) oauthWindowId = win.id
          },
        )
      } else {
        // Fallback for any non-Chrome environment (shouldn't happen
        // in a real Chrome extension, but defensive).
        window.open(oauthUrl, '_blank', 'noopener')
      }
    }
  })
})()