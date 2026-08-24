import { decryptPhi, encryptPhi, hashPhi } from './phi-crypto';

describe('PHI persistence crypto', () => {
  it('round-trips authenticated ciphertext without storing plaintext', () => {
    const value = 'Synthetic Patient';
    const encrypted = encryptPhi(value);
    expect(encrypted).toBeInstanceOf(Buffer);
    expect(encrypted?.includes(Buffer.from(value))).toBe(false);
    expect(decryptPhi(encrypted)).toBe(value);
  });

  it('uses deterministic keyed hashes for tenant-scoped lookup', () => {
    expect(hashPhi('784-synthetic')).toBe(hashPhi('784-synthetic'));
    expect(hashPhi('784-synthetic')).not.toBe(hashPhi('different'));
  });

  it('returns null for tampered ciphertext', () => {
    const encrypted = encryptPhi('member-id') as Buffer;
    encrypted[encrypted.length - 1] ^= 1;
    expect(decryptPhi(encrypted)).toBeNull();
  });
});
