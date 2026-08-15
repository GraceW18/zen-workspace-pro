// =============================================================================
// Install the in-memory D1 shim into globalThis.
//
// Run with: `bun run scripts/install-dev-db.ts`
//
// After this runs, `globalThis.__ZHUOTON_DEV_DB` is a D1Database-
// shaped object that the auth code can use without Cloudflare
// or `wrangler dev`. Use this for `vite dev` and for
// integration tests that don't need real persistence.
// =============================================================================

import { installDevDB } from './dev-db'

installDevDB()

// eslint-disable-next-line no-console
console.log('[dev-db] Installed in-memory D1 shim on globalThis.__ZHUOTON_DEV_DB')
// eslint-disable-next-line no-console
console.log('[dev-db] Auth + sync server functions will work without wrangler.')
