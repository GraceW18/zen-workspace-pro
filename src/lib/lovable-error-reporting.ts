// Error reporting stub — wire up your own service (e.g. Sentry) here if needed.
export function reportLovableError(
  error: unknown,
  _context: Record<string, unknown> = {},
): void {
  if (typeof window === "undefined") return;
  console.error("[Zhuoton] Unhandled error:", error);
}