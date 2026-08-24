import { randomUUID } from 'crypto';

/**
 * WP-75/76/77 — mock EDCH/DHPO adapter (LLD §8.4–§8.6).
 *
 * No live SOAP/EDCH channel exists. Each function is one fixed outcome:
 * upload always accepts; pollAcknowledgement always acks; pollRejection
 * always returns the Failed-Upload fixture (ECL-VR-014). Swap this file
 * for a real SOAP client (MOCK-DATA-LEDGER item #6).
 */

export type UploadResult = {
  transactionReference: string;
  accepted: boolean;
};

export type AcknowledgementResult = {
  transactionReference: string;
  status: string;
  timestamp: Date;
  errors: string[];
};

export type RejectionError = {
  ruleId: string;
  object: string;
  element: string | null;
  message: string;
  suggestedFix: string;
};

export type RejectionResult = {
  transactionReference: string;
  status: string;
  timestamp: Date;
  errors: RejectionError[];
};

export function uploadTransaction(xmlText: string): UploadResult {
  if (!xmlText) {
    throw new Error('Cannot transmit empty XML content.');
  }
  return { transactionReference: randomUUID(), accepted: true };
}

export function pollAcknowledgement(transportHandle: string): AcknowledgementResult {
  if (!transportHandle) {
    throw new Error('Cannot poll for an acknowledgement without a transport handle.');
  }
  return {
    transactionReference: randomUUID(),
    status: 'Acknowledged',
    timestamp: new Date(),
    errors: [],
  };
}

/** DHPO Failed-Upload fixture — rule id must exist in BrvrRule (FK). */
export const MOCK_REJECTION_RULE_ID = 'ECL-VR-014';

export function pollRejection(transportHandle: string): RejectionResult {
  if (!transportHandle) {
    throw new Error('Cannot poll for a rejection without a transport handle.');
  }
  return {
    transactionReference: randomUUID(),
    status: 'Rejected',
    timestamp: new Date(),
    errors: [
      {
        ruleId: MOCK_REJECTION_RULE_ID,
        object: 'Claim',
        element: 'Gross',
        message: 'Gross amount must be greater than or equal to PatientShare + Net.',
        suggestedFix: 'Recalculate Activity amounts so Gross >= PatientShare + Net.',
      },
    ],
  };
}
