import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'crypto';

function secret(name: 'PHI_ENCRYPTION_KEY' | 'PHI_HMAC_KEY'): string {
  const value = process.env[name] ?? (name === 'PHI_HMAC_KEY' ? process.env.PHI_ENCRYPTION_KEY : undefined);
  if (value) return value;
  if ((process.env.NODE_ENV ?? 'development').toLowerCase() === 'production') {
    throw new Error(`${name} is required in production.`);
  }
  return `medexa-local-${name.toLowerCase()}-not-for-production`;
}

function encryptionKey(): Buffer {
  return createHash('sha256').update(secret('PHI_ENCRYPTION_KEY'), 'utf8').digest();
}

export function encryptPhi(value: string | null): Buffer | null {
  if (!value) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

export function decryptPhi(value: Buffer | null): string | null {
  if (!value?.length) return null;
  try {
    const iv = value.subarray(0, 12);
    const tag = value.subarray(12, 28);
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function hashPhi(value: string | null): string {
  return createHmac('sha256', createHash('sha256').update(secret('PHI_HMAC_KEY'), 'utf8').digest())
    .update(value ?? '', 'utf8').digest('hex');
}
