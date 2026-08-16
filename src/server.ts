import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { installCfEnvGetter } from "./server/cloudflare-context";
import { getAppEnv } from "./server/env";
import type { AppEnv } from "./server/env";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// Cloudflare Workers passes the platform env (secrets, D1, KV, etc.) as
// the fetch handler's second argument — it is NOT process.env and it is
// NOT reachable from getRequest(). We map it into our AppEnv shape once
// per request and stash it on globalThis via installCfEnvGetter() so
// src/server/env.ts's getAppEnv() can read it synchronously from inside
// any server function that runs during this request. Without this call,
// getAppEnv() always falls through to the process.env-based local dev
// path — which is empty on Workers — producing the
// "SESSION_SECRET is not set" error even when the secret is correctly
// configured via `wrangler secret put`.
function synthAppEnv(env: Record<string, unknown>): AppEnv {
  return {
    SESSION_SECRET: (env["SESSION_SECRET"] as string) ?? "",
    COOKIE_SECURE: (env["COOKIE_SECURE"] as string) ?? "true",
    APP_ORIGIN: (env["APP_ORIGIN"] as string) ?? "",
    GOOGLE_OAUTH_CLIENT_ID: (env["GOOGLE_OAUTH_CLIENT_ID"] as string) ?? "",
    GOOGLE_OAUTH_CLIENT_SECRET: (env["GOOGLE_OAUTH_CLIENT_SECRET"] as string) ?? "",
    GOOGLE_OAUTH_REDIRECT_URI:
      (env["GOOGLE_OAUTH_REDIRECT_URI"] as string) ??
      `${(env["APP_ORIGIN"] as string) ?? ""}/api/oauth/google/callback`,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    DB: env["DB"] as any,
  };
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      // Install the per-request env getter BEFORE the framework handler
      // runs, so every server function invoked during this request can
      // call getAppEnv() and get real secrets instead of throwing.
      // env is undefined in plain Node/local dev (not a Workers fetch
      // call) — in that case getAppEnv() falls back to process.env via
      // its existing localEnvFromProcess() path, unaffected by this.
      if (env && typeof env === "object") {
        const appEnv = synthAppEnv(env as Record<string, unknown>);
        installCfEnvGetter(() => appEnv);
      }
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};