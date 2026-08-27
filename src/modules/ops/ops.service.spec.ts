import { describe, expect, it } from '@jest/globals';
import { sanitizeLogMessage } from './ops.service';

describe('ops log sanitization', () => {
  it('redacts credentials and healthcare identifiers', () => {
    const sanitized = sanitizeLogMessage(
      'Authorization: Bearer abc.def token=secret patient_id=12345 route=/health',
    );

    expect(sanitized).not.toContain('abc.def');
    expect(sanitized).not.toContain('secret');
    expect(sanitized).not.toContain('12345');
    expect(sanitized).toContain('route=/health');
  });
});
