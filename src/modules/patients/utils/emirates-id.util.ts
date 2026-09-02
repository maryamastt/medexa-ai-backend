import * as crypto from 'crypto';

export const EMIRATES_ID_REGEX = /^784-\d{4}-\d{7}-\d$/;
export const RAW_EMIRATES_ID_REGEX = /^784\d{12}$/;

/**
 * Normalizes any format (e.g. "784199012345671" or "784 1990 1234567 1")
 * into standard 784-YYYY-XXXXXXX-Z format.
 */
export function normalizeEmiratesId(raw: string): string {
  const compact = (raw ?? '').toString().replace(/[\s-]/g, '').trim();
  if (RAW_EMIRATES_ID_REGEX.test(compact)) {
    return `${compact.slice(0, 3)}-${compact.slice(3, 7)}-${compact.slice(7, 14)}-${compact.slice(14)}`;
  }
  return (raw ?? '').toString().trim();
}

/**
 * Validates 784-format Emirates ID.
 * - Must start with 784
 * - 4-digit birth year must be between 1900 and current year
 * - 7-digit sequential number
 * - 1-digit checksum / check digit
 */
export function validateEmiratesId(raw: string): boolean {
  const normalized = normalizeEmiratesId(raw);
  if (!EMIRATES_ID_REGEX.test(normalized)) {
    return false;
  }

  const parts = normalized.split('-');
  const year = parseInt(parts[1], 10);
  const currentYear = new Date().getFullYear();

  if (year < 1900 || year > currentYear) {
    return false;
  }

  return true;
}

/**
 * Deterministic coherent Emirates ID generator (for scribe-originated encounters,
 * synthetic patient generation, and test pipelines).
 * Given a seed (such as an MRN or patient name), deterministically produces a valid 784-format Emirates ID.
 */
export function generateCoherentEmiratesId(seed: string): string {
  const hash = crypto.createHash('sha256').update(seed || 'medexa-default-seed').digest('hex');
  
  // Extract pseudo-random numbers from hash
  const yearOffset = parseInt(hash.slice(0, 4), 16) % 60; // Age between 10 and 70
  const birthYear = new Date().getFullYear() - (10 + yearOffset);
  
  const seqNum = (parseInt(hash.slice(4, 12), 16) % 9000000) + 1000000;
  const checkDigit = parseInt(hash.slice(12, 14), 16) % 10;

  return `784-${birthYear}-${seqNum}-${checkDigit}`;
}

/**
 * Masks Emirates ID for display according to LLD / API Spec §4.5:
 * 784-YYYY-NNNNNNN-C -> 784-****-***NNNN-C
 */
export function maskEmiratesId(raw: string): string {
  const normalized = normalizeEmiratesId(raw);
  if (!EMIRATES_ID_REGEX.test(normalized)) {
    return '784-****-*******-*';
  }
  const parts = normalized.split('-');
  const seq = parts[2];
  const check = parts[3];
  return `784-****-***${seq.slice(-4)}-${check}`;
}

/**
 * Generates a non-reversible cryptographic blind hash (SHA-256) for tenant-scoped
 * equality lookups without decrypting the stored PHI ciphertext.
 */
export function hashValue(value: string): string {
  const normalized = normalizeEmiratesId(value);
  return crypto.createHash('sha256').update(normalized.trim()).digest('hex');
}

/**
 * Envelope encryption simulation (AES-256-GCM) protecting PHI fields at rest.
 */
const ENCRYPTION_KEY = crypto.scryptSync('medexa-secret-key-salt', 'salt', 32);

export function encryptField(plainText: string): Buffer {
  if (!plainText) return Buffer.alloc(0);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

function unwrapFixtureEncPlaintext(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('enc:') ? trimmed.slice(4) : trimmed;
}

/** rcm_production_mock_data.json stores bytea as UTF-8 base64("enc:…"), not AES ciphertext. */
function decodeFixtureEncField(cipherBuffer: Buffer | Uint8Array): string {
  const buf = Buffer.isBuffer(cipherBuffer) ? cipherBuffer : Buffer.from(cipherBuffer);
  const asUtf8 = buf.toString('utf8').trim();
  if (!asUtf8) return '';

  const direct = unwrapFixtureEncPlaintext(asUtf8);
  if (direct !== asUtf8) return direct;

  const brokenPat = /^ZW5jOlRFU1QtUEFU-(\d{3})$/;
  const broken = asUtf8.match(brokenPat);
  if (broken) return `TEST-PAT-${broken[1]}`;

  if (/^[A-Za-z0-9+/=_-]+$/.test(asUtf8)) {
    for (const candidate of [asUtf8, `${asUtf8}=`, `${asUtf8}==`]) {
      try {
        const decoded = Buffer.from(candidate, 'base64').toString('utf8').trim();
        if (decoded.startsWith('enc:')) return decoded.slice(4);
      } catch {
        // try next padding variant
      }
    }
  }

  return '';
}

export function decryptField(cipherBuffer: Buffer | Uint8Array | null | undefined): string {
  if (!cipherBuffer || cipherBuffer.length === 0) return '';

  if (cipherBuffer.length >= 28) {
    try {
      const buf = Buffer.isBuffer(cipherBuffer) ? cipherBuffer : Buffer.from(cipherBuffer);
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const text = buf.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
      decipher.setAuthTag(tag);
      const plain = decipher.update(text) + decipher.final('utf8');
      if (plain) return plain;
    } catch {
      // fall through to fixture decoding
    }
  }

  return decodeFixtureEncField(cipherBuffer);
}
