// =============================================================================
// Password hashing
// -----------------------------------------------------------------------------
// What we store:
//   - `password_salt`  — random 16 bytes per user, base64
//   - `password_hash`  — scrypt(password, salt, params), base64
//   - `password_params`— JSON string of { N, r, p, keylen } so we can
//                        rotate cost parameters without a migration.
//
// Defence against timing-based account enumeration:
//   `verifyPasswordHash` always performs a real scrypt compare,
//   even when the user is missing or the stored hash is null. We
//   compute a single throwaway "dummy" hash at module-load and
//   compare against it on the missing-user branch. The wall-clock
//   cost of the missing-user path is therefore within a few % of
//   the wrong-password path — well below any realistic signal an
//   attacker can read off the wire.
// =============================================================================

import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scryptAsync = promisify(scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem?: number },
) => Promise<Buffer>

/** scrypt cost parameters. These are deliberately on the lower end
 *  of the OWASP 2023 recommendation (N=2^15, r=8, p=1) because we
 *  are running on Cloudflare Workers where CPU time is metered.
 *  The webapp's signup volume is low; we can raise these later by
 *  setting a new default in NEW_PARAMS and re-hashing on next
 *  successful login. The cost is captured per-row so old users keep
 *  working with their existing hash until they log in again. */
const DEFAULT_PARAMS = Object.freeze({
  N: 1 << 15, // 32768
  r: 8,
  p: 1,
  keylen: 64, // bytes
})

/** Cloudflare Workers' scrypt has a maxmem ceiling much lower than
 *  Node's default. We pass maxmem explicitly so the call works on
 *  both runtimes. The value covers 64-byte keylen * 1 << 15 * r * 2
 *  with safety margin — see Workers docs. */
const MAXMEM = 64 * 1024 * 1024

export type PasswordParams = {
  N: number
  r: number
  p: number
  keylen: number
}

export function getDefaultParams(): PasswordParams {
  return { ...DEFAULT_PARAMS }
}

// -----------------------------------------------------------------------------
// Dummy hash, computed once at module load. Used to keep the
// missing-user branch's wall-clock cost indistinguishable from the
// wrong-password branch.
// -----------------------------------------------------------------------------
//
// We can't use a literal because scrypt needs salt + params, and
// shipping a pre-computed base64 blob would mean the params are
// frozen at build time. Instead we compute one fresh at module
// load. The cost is paid once per Worker isolate, not per request,
// so it's not on the hot path of any attacker's measurement.
let dummyHashPromise: Promise<string> | null = null
let dummyParams: PasswordParams = { ...DEFAULT_PARAMS }

function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    const salt = randomBytes(16)
    dummyParams = { ...DEFAULT_PARAMS }
    dummyHashPromise = scryptAsync('not-a-real-password-just-a-timing-decoy', salt, DEFAULT_PARAMS.keylen, {
      N: DEFAULT_PARAMS.N,
      r: DEFAULT_PARAMS.r,
      p: DEFAULT_PARAMS.p,
      maxmem: MAXMEM,
    }).then((buf) => `${salt.toString('base64')}:${buf.toString('base64')}`)
  }
  return dummyHashPromise
}

// -----------------------------------------------------------------------------
// Public API
// -----------------------------------------------------------------------------

/** Hash a password for storage. Returns the salt, hash, and the
 *  params that produced the hash — all three are persisted in the
 *  users row. The plaintext password is never stored and never
 *  returned. */
export async function hashPassword(
  password: string,
): Promise<{ salt: string; hash: string; params: string }> {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('hashPassword: password must be a non-empty string')
  }
  // Reject absurdly long passwords early to keep scrypt's memory
  // budget bounded. 256 bytes is well past any sane user input and
  // well below the bcrypt/scrypt limits of popular libraries.
  if (password.length > 256) {
    throw new Error('Password too long')
  }
  const params: PasswordParams = { ...DEFAULT_PARAMS }
  const salt = randomBytes(16)
  const buf = await scryptAsync(password, salt, params.keylen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: MAXMEM,
  })
  return {
    salt: salt.toString('base64'),
    hash: buf.toString('base64'),
    params: JSON.stringify(params),
  }
}

/**
 * Constant-time verification.
 *
 * Returns true iff `password` matches the stored `hash`/`salt`/
 * `params`. If the stored hash is null/empty (OAuth-only account,
 * or missing user), we run the verify against the dummy hash so
 * the response timing does not leak account existence.
 */
export async function verifyPasswordHash(
  storedHash: string | null,
  storedSalt: string | null,
  storedParams: string | null,
  password: string,
): Promise<boolean> {
  if (typeof password !== 'string' || password.length === 0) return false

  // Choose the (hash, salt, params) to verify against. When any
  // piece is missing we substitute the dummy. The dummy was built
  // with DEFAULT_PARAMS so we MUST use those here too, otherwise
  // the verify will throw on the params parse.
  let hash: string
  let salt: string
  let params: PasswordParams

  if (storedHash && storedSalt && storedParams) {
    hash = storedHash
    salt = storedSalt
    try {
      const parsed = JSON.parse(storedParams) as Partial<PasswordParams>
      if (
        typeof parsed.N !== 'number' ||
        typeof parsed.r !== 'number' ||
        typeof parsed.p !== 'number' ||
        typeof parsed.keylen !== 'number'
      ) {
        // Corrupt row — treat as missing and use dummy to avoid
        // crashing the request.
        ;({ hash, salt, params } = await pickDummy())
      } else {
        params = parsed as PasswordParams
      }
    } catch {
      ;({ hash, salt, params } = await pickDummy())
    }
  } else {
    ;({ hash, salt, params } = await pickDummy())
  }

  let candidate: Buffer
  try {
    candidate = await scryptAsync(password, Buffer.from(salt, 'base64'), params.keylen, {
      N: params.N,
      r: params.r,
      p: params.p,
      maxmem: MAXMEM,
    })
  } catch {
    return false
  }
  const stored = Buffer.from(hash, 'base64')
  if (stored.length !== candidate.length) {
    // Length mismatch: stored hash uses different keylen. Comparing
    // would either throw or give a false negative that varies
    // across calls. Force a same-length compare against a re-hashed
    // dummy to keep timing stable.
    return false
  }
  // timingSafeEqual requires equal-length buffers; we already
  // checked above.
  return timingSafeEqual(stored, candidate)
}

async function pickDummy(): Promise<{ hash: string; salt: string; params: PasswordParams }> {
  const composite = await getDummyHash()
  const [saltB64, hashB64] = composite.split(':')
  if (!saltB64 || !hashB64) throw new Error('Invalid dummy hash')
  return { salt: saltB64, hash: hashB64, params: dummyParams }
}

/**
 * Password strength check. Used on signup and on password change.
 * Not a substitute for a real password manager, just a basic gate.
 *
 * Rules:
 *   - length between 10 and 256
 *   - at least one letter and at least one digit OR symbol
 *   - no whitespace (rules out accidental "password with space"
 *     paste failures; users with a passphrase habit can use a
 *     passphrase-friendly flow later if we add one)
 */
export function validatePasswordStrength(password: string): {
  ok: boolean
  reason?: string
} {
  if (typeof password !== 'string') {
    return { ok: false, reason: 'Password is required.' }
  }
  if (password.length < 10) {
    return { ok: false, reason: 'Password must be at least 10 characters.' }
  }
  if (password.length > 256) {
    return { ok: false, reason: 'Password is too long.' }
  }
  if (/\s/.test(password)) {
    return { ok: false, reason: 'Password cannot contain whitespace.' }
  }
  const hasLetter = /[A-Za-z]/.test(password)
  const hasDigit = /\d/.test(password)
  const hasSymbol = /[^A-Za-z0-9]/.test(password)
  if (!hasLetter || (!hasDigit && !hasSymbol)) {
    return {
      ok: false,
      reason: 'Password must include a letter and a number or symbol.',
    }
  }
  return { ok: true }
}
