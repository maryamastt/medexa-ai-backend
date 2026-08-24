import {
  pollAcknowledgement,
  pollRejection,
  uploadTransaction,
  MOCK_REJECTION_RULE_ID,
} from './edch-transport';

describe('edch-transport (WP-75/76/77 mock)', () => {
  it('uploadTransaction mints a unique accepted reference', () => {
    const a = uploadTransaction('<Claim.Submission/>');
    const b = uploadTransaction('<Claim.Submission/>');
    expect(a.accepted).toBe(true);
    expect(a.transactionReference).not.toBe(b.transactionReference);
  });

  it('uploadTransaction rejects empty XML', () => {
    expect(() => uploadTransaction('')).toThrow(/empty XML/);
  });

  it('pollAcknowledgement returns Acknowledged with empty errors', () => {
    const ack = pollAcknowledgement('payload-id');
    expect(ack.status).toBe('Acknowledged');
    expect(ack.errors).toEqual([]);
    expect(ack.timestamp).toBeInstanceOf(Date);
  });

  it('pollRejection returns ECL-VR-014 Failed-Upload fixture', () => {
    const rejection = pollRejection('payload-id');
    expect(rejection.status).toBe('Rejected');
    expect(rejection.errors[0].ruleId).toBe(MOCK_REJECTION_RULE_ID);
    expect(rejection.errors[0].object).toBe('Claim');
  });

  it('polls require a transport handle', () => {
    expect(() => pollAcknowledgement('')).toThrow(/transport handle/);
    expect(() => pollRejection('')).toThrow(/transport handle/);
  });
});
