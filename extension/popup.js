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
// Completion detection — why we listen to onUpdated:
//   We can't rely on chrome.windows.onRemoved alone, because the
//   natural user flow is: sign in → land on /app in the new tab →
//   KEEP that tab open to use the workspace. If we only send
//   OAUTH_FINISHED when the tab is closed, the popup never updates
//   until the user manually refocuses it.
//
//   Instead, watch the OAuth tab's URL via chrome.tabs.onUpdated.
//   When the tab navigates away from accounts.google.com and back
//   to the webapp origin (the callback URL, /app, /extension, or
//   /account), the OAuth is complete — the server has set the
//   session cookie in the 302 response. Send OAUTH_FINISHED
//   immediately. The user doesn't have to close anything.
//
//   onRemoved is kept as a fallback for the abandoned-flow case.
//
// IMPORTANT — chrome.windows.create's Window object does NOT
// include a `tabs` property in Chrome. You have to use
// chrome.tabs.query({ windowId }) to find the tab inside the
// newly-created window. The previous version assumed win.tabs was
// populated and silently set oauthTabId to undefined, which made
// the onUpdated listener a no-op. This version uses the query API.

(function () {
  // APP_ORIGIN is provided by config.js. Fall back to the
  // production origin if config.js is ever missing.
  const APP_ORIGIN =
    (typeof window.APP_ORIGIN !== 'undefined' && window.APP_ORIGIN) ||
    'https://zhuoton.wge1600.workers.dev'

  const iframe = document.getElementById('app')
  const openLink = document.getElementById('open')
  if (openLink) openLink.href = APP_ORIGIN + '/app'
  if (!iframe) return

  // (1) Point the iframe at the webapp's /extension route.
  iframe.src = APP_ORIGIN + '/extension?popup=1'

  // Track the OAuth window + tab so we can detect when the OAuth
  // flow completes (whether by successful navigation or by the
  // user closing the tab).
  let oauthWindowId = null
  let oauthTabId = null
  // Guard so we don't double-fire OAUTH_FINISHED if both onUpdated
  // and onRemoved trigger for the same OAuth flow.
  let finished = false

  function notifyIframeFinished() {
    if (finished) return
    finished = true
    try {
      iframe.contentWindow?.postMessage(
        { source: 'zhuoton-extension', type: 'OAUTH_FINISHED' },
        APP_ORIGIN,
      )
    } catch {
      // iframe may have navigated away — ignore
    }
  }

  function isWebappUrl(url) {
    if (!url || !url.startsWith(APP_ORIGIN)) return false
    return (
      url.includes('/api/oauth/google/callback') ||
      url.includes('/app') ||
      url.includes('/extension') ||
      url.includes('/account')
    )
  }

  // Primary completion signal: watch the OAuth tab's URL.
  // Fires the moment the tab leaves Google's auth page and lands
  // back on the webapp (which is when the session cookie is set).
  if (
    typeof chrome !== 'undefined' &&
    chrome.tabs &&
    chrome.tabs.onUpdated
  ) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (oauthTabId === null || tabId !== oauthTabId) return
      if (isWebappUrl(changeInfo.url)) {
        notifyIframeFinished()
      }
    })
  }

  // Fallback completion signal: the OAuth window was closed
  // without the tab ever landing on a webapp URL (user abandoned
  // the flow). We still notify the iframe so it can reset.
  if (
    typeof chrome !== 'undefined' &&
    chrome.windows &&
    chrome.windows.onRemoved
  ) {
    chrome.windows.onRemoved.addListener((windowId) => {
      if (windowId === oauthWindowId) {
        oauthWindowId = null
        oauthTabId = null
        notifyIframeFinished()
      }
    })
  }

  // (2) Listen for OAuth requests from the iframe.
  window.addEventListener('message', (e) => {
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
        // Reset the finished guard for a new OAuth attempt.
        finished = false
        chrome.windows.create(
          {
            url: oauthUrl,
            type: 'normal',
            width: 520,
            height: 720,
            focused: true,
          },
          (win) => {
            if (!win) return
            oauthWindowId = win.id
            // chrome.windows.create's Window object does NOT include
            // `tabs` in Chrome. We have to query for them. The new
            // window has exactly one tab (the URL we passed in), so
            // tabs[0] is our OAuth tab.
            chrome.tabs.query({ windowId: win.id }, (tabs) => {
              if (tabs && tabs.length > 0) {
                oauthTabId = tabs[0].id
              }
            })
          },
        )
      } else {
        window.open(oauthUrl, '_blank', 'noopener')
      }
    }
  })
})()