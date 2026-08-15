// =============================================================================
// Validation schemas for the auth + sync server functions.
// -----------------------------------------------------------------------------
// We use Zod for the same reason every TanStack Start example does:
//   - The .validator() adapter on createServerFn takes a Zod
//     schema or a function. Using a schema gives us typed
//     downstream code AND a uniform error path.
//   - Zod's error messages are predictable; the client-side
//     mirror of these (src/lib/auth-schemas.ts on the webapp)
//     can re-use the same shape for client-side validation
//     before the request even leaves the browser.
//
// IMPORTANT: this file is SAFE to import from client code. The
// .functions.ts files import from it; the .server.ts files do
// not. Keep this file dependency-free (no D1, no node:crypto,
// no env reads).
// =============================================================================

import { z } from 'zod'
import { USER_DATA_KINDS } from './db'

// -----------------------------------------------------------------------------
// Email. We normalise to lowercase on the server; the schema
// enforces shape only. The .refine() below rejects the
// pathological-but-syntactically-valid addresses that some
// real-world systems use (RFC 5321 allows them but they break
// password-reset emails at the SMTP layer).
// -----------------------------------------------------------------------------
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Email is required.')
  .max(254, 'Email is too long.')
  .email('Please enter a valid email address.')
  // Reject any address with an RFC-5321 quoted local part — most
  // email providers don't accept mail to those, and the user
  // never types them deliberately. Refusing here gives a much
  // better error than "your reset link was never delivered".
  .refine((s) => !/^"[^"]+"@/.test(s), {
    message: 'Quoted local parts are not supported.',
  })

// -----------------------------------------------------------------------------
// Password. The schema enforces the SHAPE only (length and
// non-empty); strength rules live in password.server.ts:validatePasswordStrength
// and run inside the handler so we can return a stable error
// message to the client.
// -----------------------------------------------------------------------------
export const passwordSchema = z
  .string()
  .min(1, 'Password is required.')
  .max(256, 'Password is too long.')

// -----------------------------------------------------------------------------
// Auth server-function inputs.
// -----------------------------------------------------------------------------

export const signUpInputSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  /** Display name. Falls back to the local part of the email if
   *  empty. The schema accepts 1..80 chars after trim. */
  displayName: z
    .string()
    .trim()
    .max(80, 'Display name is too long.')
    .optional(),
})
export type SignUpInput = z.infer<typeof signUpInputSchema>

export const signInInputSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
})
export type SignInInput = z.infer<typeof signInInputSchema>

export const passwordResetRequestInputSchema = z.object({
  email: emailSchema,
})
export type PasswordResetRequestInput = z.infer<
  typeof passwordResetRequestInputSchema
>

export const passwordResetConfirmInputSchema = z.object({
  token: z.string().min(20).max(256),
  newPassword: passwordSchema,
})
export type PasswordResetConfirmInput = z.infer<
  typeof passwordResetConfirmInputSchema
>

export const changePasswordInputSchema = z.object({
  currentPassword: passwordSchema,
  newPassword: passwordSchema,
})
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>

export const updateProfileInputSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  avatarUrl: z
    .string()
    .url()
    .max(2048)
    .nullable()
    .optional(),
})
export type UpdateProfileInput = z.infer<typeof updateProfileInputSchema>

// -----------------------------------------------------------------------------
// Sync server-function inputs.
// -----------------------------------------------------------------------------

/** A single user-data kind for a targeted pull. Used by the
 *  "I just changed the timer, give me the latest from the server"
 *  fast path; the bulk pull uses the same shape across kinds. */
export const pullKindInputSchema = z.object({
  kind: z.enum(USER_DATA_KINDS as [string, ...string[]]),
})

/** Bulk pull — empty array = pull everything. */
export const pullInputSchema = z.object({
  kinds: z.array(z.enum(USER_DATA_KINDS as [string, ...string[]])).optional(),
})

export const pushItemInputSchema = z.object({
  kind: z.enum(USER_DATA_KINDS as [string, ...string[]]),
  /** Raw JSON payload as a string. The server does NOT parse
   *  this — the webapp owns the schema inside. Storing it as a
   *  string keeps the server-side parser free of any webapp
   *  type evolution. */
  payload: z.string().min(2).max(2 * 1024 * 1024), // 2MB ceiling per kind
  /** Schema version of the payload (incremented by the webapp
   *  on breaking changes). */
  version: z.number().int().min(0).max(1_000_000),
})

export const pushInputSchema = z.object({
  items: z.array(pushItemInputSchema).min(1).max(USER_DATA_KINDS.length),
})
export type PushInput = z.infer<typeof pushInputSchema>

// -----------------------------------------------------------------------------
// Webapp-returned shapes. These are the shapes the auth/sync
// functions hand back to the client. Centralising them here
// keeps the client-side mirror in lock-step.
// -----------------------------------------------------------------------------

export const currentUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  primaryProvider: z.enum(['password', 'google', 'microsoft']),
  // Linked OAuth providers (for the "Connected accounts" panel).
  linkedProviders: z.array(
    z.object({
      provider: z.enum(['google', 'microsoft']),
      profileEmail: z.string().nullable(),
      profileName: z.string().nullable(),
      linkedAt: z.number(),
    }),
  ),
  // Whether the user is in "guest" or "signed-in" mode. The
  // webapp's UI uses this to decide which storage layer to
  // read from (chrome.storage.local vs D1).
  mode: z.literal('signed-in'),
  createdAt: z.number(),
})
export type CurrentUser = z.infer<typeof currentUserSchema>

export const guestUserSchema = z.object({
  mode: z.literal('guest'),
})
export type GuestUser = z.infer<typeof guestUserSchema>

export const authResultSchema = z.discriminatedUnion('mode', [
  currentUserSchema.extend({ mode: z.literal('signed-in') }),
  guestUserSchema,
])
export type AuthResult = z.infer<typeof authResultSchema>
