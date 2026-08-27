import { Logger } from '@nestjs/common';

const log = new Logger('ReconFhirPaymentPublish');

export interface FhirPaymentReconciliationArtifact {
  resourceType: 'PaymentReconciliation';
  status: 'active';
  created: string;
  paymentDate: string;
  outcome: 'complete';
  disposition: string;
  identifier?: Array<{ system: string; value: string }>;
  extension?: Array<{ url: string; valueString: string }>;
}

/**
 * Thin FHIR PaymentReconciliation JSON after successful post — log only.
 * Does not rewrite the fhir module.
 */
export function publishPaymentReconciliationFhir(input: {
  tenantId: string;
  claimId: string;
  reconciliationId: string;
  postedAt: Date;
  paidAed?: number;
}): FhirPaymentReconciliationArtifact {
  const artifact: FhirPaymentReconciliationArtifact = {
    resourceType: 'PaymentReconciliation',
    status: 'active',
    created: input.postedAt.toISOString(),
    paymentDate: input.postedAt.toISOString().slice(0, 10),
    outcome: 'complete',
    disposition: `Medexa recon post ${input.reconciliationId}`,
    identifier: [
      { system: 'urn:medexa:reconciliation', value: input.reconciliationId },
      { system: 'urn:medexa:claim', value: input.claimId },
    ],
    extension: [
      { url: 'urn:medexa:tenant', valueString: input.tenantId },
      ...(input.paidAed != null
        ? [{ url: 'urn:medexa:paidAed', valueString: String(input.paidAed) }]
        : []),
    ],
  };
  log.log(
    `FHIR PaymentReconciliation stub: claim=${input.claimId} recon=${input.reconciliationId}`,
  );
  return artifact;
}
