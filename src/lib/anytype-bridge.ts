// =============================================================================
// Anytype bridge — page-side wrapper for the Anytype desktop local API.
//
// The Anytype desktop app exposes an HTTP API on localhost:31009 (see
// https://developers.anytype.io). The Zhuoton webapp lives in a different
// origin and has no host permission for localhost, so it can't fetch
// the API directly. Instead, the page posts window messages here, which
// the content script (extension/webapp-bridge.js) relays to the
// extension's background service worker, which is the only context the
// manifest grants http://localhost:31009/* to.
//
// Auth model:
//   - The page calls requestChallenge() → bg POSTs /v1/auth/challenges
//     → returns a challenge_id. The user opens (or already has open)
//     the Anytype desktop app, which shows a 4-digit code.
//   - The page calls createApiKey(challengeId, code) → bg POSTs
//     /v1/auth/api_keys → returns the persistent api_key. The bg
//     caches the key in chrome.storage.local["anytypeApiKey"].
//   - All subsequent calls (listSpaces, createObject, ...) flow through
//     the same anytypeApiCall() helper, which the bg runs with the
//     cached api_key as a bearer token.
//
// Errors:
//   "no-bridge"     — content script isn't loaded (no extension, or
//                      extension not built / reloaded). Surfaces in the
//                      UI as "open the extension popup to enable
//                      Anytype" rather than as a generic "fetch failed".
//   "no-anytype"    — bg can't reach localhost:31009. Means the
//                      Anytype desktop app isn't running.
//   "auth"          — bg's cached api_key is missing or rejected.
//                      Triggers a reconnect on the page side.
//   "network"       — Anytype returned 5xx, or the request timed out,
//                      or the body was malformed.
//
// One-way scope: the brief from the user is "export notes to Anytype,
// no two-way sync". This module deliberately does NOT expose a
// pull/list-and-import helper. The createObject() call is the only
// write surface; reads (listSpaces) are limited to picking a
// destination for the push.
// =============================================================================
/** Shape of one entry in `GET /v1/spaces`. Anytype returns more
 *  fields (icon, participants, ...) but only id + name are needed
 *  for the "pick a destination" picker in the UI. */
export type AnytypeSpace = {
  id: string;
  name: string;
};
/** Subset of `POST /v1/spaces/:id/objects` we care about — the id of
 *  the just-created object, returned so the page can record it on
 *  the local note (`syncedTo` field in the future, or just for
 *  the success toast right now). */
export type AnytypeCreatedObject = {
  objectId: string;
  spaceId: string;
  name: string;
};
export class AnytypeBridgeError extends Error {
  kind: "no-bridge" | "no-anytype" | "auth" | "network";
  constructor(kind: AnytypeBridgeError["kind"], message: string) {
    super(message);
    this.kind = kind;
    this.name = "AnytypeBridgeError";
  }
}
// ── Low-level relay ─────────────────────────────────────────────────────────
//
// Mirrors google-calendar.ts: the page posts a window message, the
// content-script bridge relays it to the background, and the
// background's response is mirrored back as <TYPE>_RESPONSE with
// the matching requestId.
//
// Bridge timeout: 10s. The old 5-minute timeout was way too long
// for a local round-trip (background fetch to localhost:31009 +
// postMessage relay is well under a second on a working setup).
// 10s leaves headroom for a cold start / busy machine while still
// surfacing a real "bridge dead" error in seconds, not minutes.
const BRIDGE_TIMEOUT_MS = 10 * 1000;
type BridgeResponse =
  | { ok: true; [k: string]: unknown }
  | { ok: false; kind?: string; error?: string };
function isAnytypeBridgeAvailable(): boolean {
  // The content script injects a listener that mirrors
  // `<TYPE>_RESPONSE` messages back. We can't directly probe for
  // its presence from the page (it's in the isolated world), so
  // we use the "Any chrome.* API surfaced into the page?" check
  // that google-calendar.ts uses for the same purpose. If
  // chrome.runtime.id is defined, the page is running inside an
  // extension context, which is a strong (not perfect) signal
  // that the content script is loaded on this origin. The actual
  // connectivity check happens via the bridge timeout — if no
  // response comes back, we surface "no-bridge".
  if (typeof globalThis === "undefined") return false;
  const chromeApi = (globalThis as typeof globalThis & { chrome?: any })
    .chrome;
  return Boolean(
    typeof chromeApi !== "undefined" &&
      typeof chromeApi.runtime !== "undefined" &&
      typeof chromeApi.runtime.id === "string" &&
      chromeApi.runtime.id.length > 0,
  );
}
function callBridge<T extends BridgeResponse>(
  type: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  if (typeof window === "undefined") {
    return Promise.reject(
      new AnytypeBridgeError(
        "no-bridge",
        "Anytype export only works in a browser context with the extension loaded.",
      ),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const requestId = Math.random().toString(36).slice(2, 12);
    const onMessage = (ev: MessageEvent) => {
      // NOTE: do NOT gate on `ev.source !== window` here. The
      // response is posted from the content script's ISOLATED world
      // (see extension/webapp-bridge.js), and in Manifest V3 the
      // isolated `window` is a different object from the page's
      // MAIN-world `window`. `ev.source` will never `===` the
      // page's `window`, so the old check rejected every response
      // and the bridge timed out on every call. The
      // `d.source === "zhuoton-extension"` guard below already
      // filters out anything not from our extension.
      const d = ev.data;
      if (!d || d.source !== "zhuoton-extension") return;
      if (d.type !== type + "_RESPONSE") return;
      if (d.requestId !== requestId) return;
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      if (d.ok) {
        resolve(d as unknown as T);
      } else {
        const kind = (d.kind === "no-anytype" || d.kind === "auth" || d.kind === "network")
          ? d.kind
          : "network";
        reject(
          new AnytypeBridgeError(
            kind as AnytypeBridgeError["kind"],
            d.error || "Anytype call failed.",
          ),
        );
      }
    };
    window.addEventListener("message", onMessage);
    window.postMessage(
      { source: "zhuoton-webapp", type, requestId, ...payload },
      window.location.origin,
    );
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(
        new AnytypeBridgeError(
          "no-bridge",
          "Zhuoton browser extension isn't responding. If you haven't installed it yet, load it as an unpacked extension from the project's `extension/` folder, then reload this page.",
        ),
      );
    }, BRIDGE_TIMEOUT_MS);
  });
}
// ── Public API ─────────────────────────────────────────────────────────────
/** Check whether the extension bridge is reachable. Synchronous and
 *  best-effort — the real check is whether a relayed call returns
 *  within BRIDGE_TIMEOUT_MS. Useful for the IntegrationsPanel to
 *  decide between "click to connect" and a "needs the extension"
 *  empty state without waiting for a round-trip. */
export function hasAnytypeBridge(): boolean {
  return isAnytypeBridgeAvailable();
}
/** Initiate the 4-digit-code auth flow. Returns a challenge_id the
 *  user must match against the code Anytype shows in its desktop
 *  app. The `appName` is the label Anytype shows in its consent
 *  dialog ("Zhuoton wants to access your Anytype…"). */
export async function requestChallenge(
  appName = "Zhuoton",
): Promise<{ challengeId: string }> {
  const res = await callBridge<{ ok: true; challengeId: string }>(
    "ANYTYPE_CHALLENGE",
    { appName },
  );
  if (!res.challengeId) {
    throw new AnytypeBridgeError("network", "Anytype challenge response missing challenge_id.");
  }
  return { challengeId: res.challengeId };
}
/** Exchange a challenge_id + the 4-digit code Anytype showed for a
 *  persistent api_key. The bg caches the key on success; subsequent
 *  `anytypeApiCall` requests use it automatically. */
export async function createApiKey(
  challengeId: string,
  code: string,
): Promise<void> {
  await callBridge<{ ok: true }>("ANYTYPE_CREATE_API_KEY", { challengeId, code });
}
/** Drop the cached api_key + the cached space list. Local-only —
 *  Anytype has no revoke endpoint. The key becomes unusable the
 *  next time the user signs out of Anytype or deletes the key from
 *  Anytype's API settings. */
export async function disconnectAnytype(): Promise<void> {
  await callBridge<{ ok: true }>("ANYTYPE_DISCONNECT", {});
}
/** Low-level: any authenticated call to the Anytype local API.
 *  The bg attaches the cached api_key. Used by `listSpaces` and
 *  `createObject` below; exposed for any future read the page
 *  might need (listObjects, search, ...) without re-plumbing the
 *  bridge. */
export async function anytypeApiCall<T = unknown>(opts: {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
}): Promise<T> {
  const method = (opts.method ?? "GET").toUpperCase();
  const res = await callBridge<BridgeResponse & { status: number; body: string }>(
    "ANYTYPE_API_CALL",
    {
      method,
      path: opts.path,
      ...(opts.body !== undefined ? { body: opts.body } : {}),
    },
  );
  // The bg passes through the raw text body so the page can parse
  // it with the right shape for each endpoint. An ok response with
  // an empty body (e.g. DELETE) is fine; we return undefined.
  if (typeof (res as { body?: unknown }).body !== "string") {
    return undefined as T;
  }
  try {
    return JSON.parse((res as { body: string }).body) as T;
  } catch {
    throw new AnytypeBridgeError(
      "network",
      "Anytype returned a non-JSON response. The desktop app may be out of date — update it and try again.",
    );
  }
}
/** List the user's Anytype spaces. Used by the IntegrationsPanel
 *  to render a space picker. Cached by the bg for 5 minutes
 *  (refreshSpacesCache=true from a successful /v1/spaces call). */
export async function listSpaces(): Promise<AnytypeSpace[]> {
  const data = await anytypeApiCall<{ data?: AnytypeSpace[] }>({
    method: "GET",
    path: "/v1/spaces",
  });
  if (!data || !Array.isArray(data.data)) return [];
  // Trim to just the fields the picker actually needs — Anytype
  // returns more (icon, description, members) and we don't want
  // the page's storage to carry the full blob.
  return data.data.map((s) => ({ id: s.id, name: s.name ?? "(untitled space)" }));
}
/** Create a new page object in `spaceId` with `name` + optional
 *  markdown `body`. Returns the id of the created object so the
 *  page can record the linkage (today we just toast it; tomorrow
 *  the `Note.syncedTo` field can carry it). */
export async function createObject(
  spaceId: string,
  opts: { name: string; body?: string },
): Promise<AnytypeCreatedObject> {
  const data = await anytypeApiCall<{
    object?: { id: string };
    // Anytype's response shape has shifted between versions;
    // accept either the wrapped `object` form or a flat `id`.
    id?: string;
  }>({
    method: "POST",
    path: `/v1/spaces/${encodeURIComponent(spaceId)}/objects`,
    body: {
      name: opts.name,
      // The simplest cross-version compatible body: Anytype's
      // objects accept `body` as plain markdown. Some versions
      // also accept `markdown` and `icon` — omitted here so a
      // future upgrade that deprecates any of them doesn't break
      // us.
      ...(opts.body !== undefined ? { body: opts.body } : {}),
      // The "page" type key is the universal "basic note" type
      // every Anytype space ships with. Using it means we don't
      // need to run a "create the type if missing" setup wizard
      // before the first push — if the user has deleted the Page
      // type, the API will return 400 and the page renders that
      // as a clear "restore the Page type in Anytype" message.
      type_key: "page",
    },
  });
  const objectId = data?.object?.id ?? data?.id;
  if (!objectId) {
    throw new AnytypeBridgeError(
      "network",
      "Anytype accepted the create call but didn't return an object id.",
    );
  }
  return { objectId, spaceId, name: opts.name };
}