import { createHash, timingSafeEqual } from 'node:crypto';

/** Header the Next.js Eligibility proxy sends; never accepted as browser identity. */
export const ELIGIBILITY_QA_INGRESS_HEADER = 'x-medexa-eligibility-qa-key';

/**
 * Narrow Check-In / Eligibility surface that may be published on API Gateway.
 * Unrelated modules (denials, claims, etc.) must stay off the public ingress.
 */
export function isEligibilityQaIngressPath(
  method: string,
  url: string,
): boolean {
  const verb = method.toUpperCase();
  const path = (url.split('?')[0] || '/').replace(/\/+$/, '') || '/';
  const normalized = path.replace(/^\/api\/v1(?=\/|$)/, '') || '/';

  const rules: Array<[RegExp, readonly string[]]> = [
    [/^\/patients\/lookup$/, ['POST']],
    [/^\/facilities$/, ['GET']],
    [/^\/coverages$/, ['GET']],
    [/^\/visits$/, ['GET', 'POST']],
    [/^\/visits\/[^/]+$/, ['GET']],
    [/^\/visits\/[^/]+\/eligibility$/, ['GET', 'POST']],
    [/^\/visits\/[^/]+\/eligibility\/(history|benefits)$/, ['GET']],
    [/^\/visits\/[^/]+\/eligibility\/(resolve|bypass|reconcile)$/, ['POST']],
    [/^\/reviewer-inbox\/eligibility$/, ['GET']],
    [/^\/reviewer-inbox\/eligibility\/[^/]+\/resolve$/, ['POST']],
    [/^\/eligibility\/status$/, ['GET']],
  ];

  return rules.some(
    ([pattern, methods]) => pattern.test(normalized) && methods.includes(verb),
  );
}

export function safeEqualText(
  actual: string | undefined,
  expected: string,
): boolean {
  if (!actual) return false;
  const actualHash = createHash('sha256').update(actual).digest();
  const expectedHash = createHash('sha256').update(expected).digest();
  return timingSafeEqual(actualHash, expectedHash);
}
