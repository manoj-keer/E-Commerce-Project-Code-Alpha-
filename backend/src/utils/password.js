import argon2 from 'argon2';

/**
 * Argon2id Password Hashing Parameters
 *
 * Selected in accordance with OWASP Password Storage Cheat Sheet recommendations
 * balanced for responsive Node.js authentication throughput:
 * - Variant: Argon2id (hybrid resistance against side-channel and GPU cracking attacks)
 * - Memory Cost: 19456 KiB (~19 MiB)
 * - Time Cost (Iterations): 2
 * - Parallelism: 1 thread
 * - Hash Length: 32 bytes (256 bits)
 */
export const ARGON2ID_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
  hashLength: 32
});

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

let dummyHashPromise = null;

/**
 * Lazily computes a single valid Argon2id dummy hash used to equalize verification
 * timing when a login attempt references a non-existent email address.
 *
 * @returns {Promise<string>}
 */
function getDummyPasswordHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash(
      'dummy_unmatched_password_for_timing_safety_only',
      ARGON2ID_OPTIONS
    );
  }
  return dummyHashPromise;
}

/**
 * Hashes a plaintext password using Argon2id without trimming or altering characters.
 *
 * @param {string} plainPassword
 * @returns {Promise<string>}
 */
export async function hashPassword(plainPassword) {
  if (typeof plainPassword !== 'string') {
    throw new Error('Password must be a string');
  }
  if (
    plainPassword.length < MIN_PASSWORD_LENGTH ||
    plainPassword.length > MAX_PASSWORD_LENGTH
  ) {
    throw new Error(
      `Password length must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`
    );
  }

  return argon2.hash(plainPassword, ARGON2ID_OPTIONS);
}

/**
 * Verifies a plaintext password against a stored Argon2id hash.
 *
 * @param {string} storedHash
 * @param {string} plainPassword
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(storedHash, plainPassword) {
  if (
    typeof storedHash !== 'string' ||
    !storedHash.startsWith('$argon2id$') ||
    typeof plainPassword !== 'string' ||
    plainPassword.length > MAX_PASSWORD_LENGTH
  ) {
    return false;
  }

  try {
    return await argon2.verify(storedHash, plainPassword);
  } catch {
    return false;
  }
}

/**
 * Timing-safe password verification that executes a full Argon2id verification
 * even when the target account does not exist (`storedHash` is null/undefined).
 * Prevents timing-attack user enumeration on POST /api/auth/login.
 *
 * @param {string | null | undefined} storedHash
 * @param {string} plainPassword
 * @returns {Promise<boolean>}
 */
export async function verifyPasswordTimingSafe(storedHash, plainPassword) {
  if (!storedHash) {
    const dummyHash = await getDummyPasswordHash();
    await verifyPassword(dummyHash, plainPassword || 'invalid');
    return false;
  }

  return verifyPassword(storedHash, plainPassword);
}
