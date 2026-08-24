import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';

/** Documented mock — not a real KMS signature (MOCK-DATA-LEDGER item #7). */
export const MOCK_SIGNING_ALGORITHM = 'MOCK-UNSIGNED-SHA256';

export interface ClaimSignature {
  signerLicenceId: string;
  signedAt: Date;
  algorithm: string;
  reference: string;
}

export function signClaimSubmissionXml(
  xmlText: string,
  facilityLicense: string,
  signedAt: Date = new Date(),
): ClaimSignature {
  if (!xmlText) {
    throw new Error('Cannot sign empty XML content.');
  }
  if (!facilityLicense) {
    throw new Error('A facility license (signerLicenceId) is required to sign a claim.');
  }

  const digest = createHash('sha256').update(xmlText, 'utf8').digest();
  const reference = `mock-sig:${digest.toString('base64url')}`;

  return {
    signerLicenceId: facilityLicense,
    signedAt,
    algorithm: MOCK_SIGNING_ALGORITHM,
    reference,
  };
}

@Injectable()
export class ClaimSigningService {
  signClaimSubmissionXml = signClaimSubmissionXml;
}
