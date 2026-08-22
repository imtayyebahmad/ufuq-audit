import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM at-rest encryption for OAuth tokens.
 *
 * `GscIntegration.accessTokenEnc` / `.refreshTokenEnc` are documented in
 * schema.prisma as "encrypted at rest ... via KMS-held key" — this is that
 * encryption, keyed from `ENCRYPTION_KEY` (32 bytes, hex-encoded) rather than
 * a KMS call, since no KMS is wired up yet. Swapping the key source later
 * does not change the stored format.
 *
 * Format: `<iv-hex>:<authTag-hex>:<ciphertext-hex>`, so a plaintext key
 * rotation is detectable (a different key produces a GCM auth-tag failure,
 * not silently wrong plaintext) and the stored value is safe to log the
 * *shape* of without leaking the secret.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12; // NIST-recommended for GCM

/** See DecryptionError above: same structural non-retryable marker. */
export class EncryptionKeyError extends Error {
  readonly nonRetryable = true as const;
  constructor(message: string) {
    super(message);
    this.name = 'EncryptionKeyError';
  }
}

function loadKey(hexKey: string | null | undefined): Buffer {
  if (!hexKey) {
    throw new EncryptionKeyError('ENCRYPTION_KEY is not configured');
  }
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) {
    throw new EncryptionKeyError(`ENCRYPTION_KEY must decode to 32 bytes (got ${key.length}) — expected 64 hex characters`);
  }
  return key;
}

export function encryptToken(plaintext: string, hexKey: string | null | undefined): string {
  const key = loadKey(hexKey);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext.toString('hex')}`;
}

/**
 * `nonRetryable: true` matches the structural marker `@ufuq/integrations`
 * checks for (`isNonRetryable`, in errors.ts) without adding a compile-time
 * dependency on that package from this one. A decryption failure — wrong or
 * rotated `ENCRYPTION_KEY`, or a tampered/corrupted stored value — cannot be
 * fixed by trying again, so any caller that classifies errors this way (the
 * worker's enrichment processors do) fails fast on it instead of burning a
 * queue's full retry budget.
 */
export class DecryptionError extends Error {
  readonly nonRetryable = true as const;
  constructor(message: string) {
    super(message);
    this.name = 'DecryptionError';
  }
}

export function decryptToken(stored: string, hexKey: string | null | undefined): string {
  const key = loadKey(hexKey);
  const parts = stored.split(':');
  if (parts.length !== 3) {
    throw new DecryptionError('Stored token is not in the expected iv:authTag:ciphertext format');
  }
  const [ivHex, authTagHex, ciphertextHex] = parts as [string, string, string];

  try {
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertextHex, 'hex')), decipher.final()]);
    return plaintext.toString('utf8');
  } catch (err) {
    // GCM's auth tag check fails closed on a wrong key or tampered ciphertext
    // — surfaced as one error rather than distinguishing the two, since
    // neither is recoverable and the caller's response is identical either way.
    throw new DecryptionError(`Failed to decrypt token: ${err instanceof Error ? err.message : String(err)}`);
  }
}
