(function () {
  // APP_ORIGIN is provided by config.js. Fall back to the
  // production origin if config.js is ever missing.
  const APP_ORIGIN =
    (typeof window.APP_ORIGIN !== 'undefined' && window.APP_ORIGIN) ||
    'https://zhuoton.application-web.workers.dev'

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