import { Injectable } from '@nestjs/common';
import { decryptPhi, encryptPhi } from '../../../infrastructure/database/phi-crypto';

/** Encrypts section narrative for note_section.body_enc (PHI at rest). */
@Injectable()
export class ConsultationNoteSectionCryptoService {
  encryptNarrative(narrative: string): Buffer {
    if (!narrative) {
      return Buffer.alloc(0);
    }
    const encrypted = encryptPhi(narrative);
    if (!encrypted) {
      throw new Error('Failed to encrypt section narrative');
    }
    return encrypted;
  }

  /** Prisma Bytes fields expect Uint8Array<ArrayBuffer> in this codebase's generated client. */
  encryptNarrativeForStorage(narrative: string): Uint8Array<ArrayBuffer> {
    const encrypted = this.encryptNarrative(narrative);
    const copy = new Uint8Array(encrypted.byteLength);
    copy.set(encrypted);
    return copy;
  }

  decryptNarrative(bodyEnc: Buffer | Uint8Array): string {
    const buffer = Buffer.isBuffer(bodyEnc) ? bodyEnc : Buffer.from(bodyEnc);
    return decryptPhi(buffer) ?? '';
  }
}
