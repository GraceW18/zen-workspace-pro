// =============================================================================
// Email worker entry point.
// -----------------------------------------------------------------------------
//
// We expose a Cloudflare Email Routing handler that:
//   1. Wakes up on a cron (every minute) and on D1 triggers
//      (via a CDC stream — out of scope for the auth slice).
//   2. Reads pending password_reset rows.
//   3. Sends the email via the configured vendor (Resend /
//      SendGrid / SES — vendor is selected by an env var).
//   4. Marks the row as sent.
//
// For the MVP we provide the SHAPE — the actual vendor call
// is a one-liner once the operator picks the vendor. Keeping
// it out of the auth slice means the auth hot path doesn't
// pay email-vendor latency.
// =============================================================================

// Intentionally empty for now; populated by the email-worker PR.
// See scripts/dev-db.ts for the in-memory D1 shim this worker
// would use in dev.

// (Exported only so the bundler doesn't drop this file when
// the email worker is added.)
export {}
