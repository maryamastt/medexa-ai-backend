export interface PayerEligibilityRecord {
  fullName: string;
  emiratesId: string;
  dateOfBirth: string | null;
  gender: string | null;
  payerId: string;
  memberId: string;
  policyNumber: string;
  networkId: string;
  membershipActive?: boolean | null;
  coverageEffectiveFrom: string | null;
  coverageEffectiveTo: string | null;
  coveredServices?: string[] | null;
  benefitDetails: PayerBenefitDetails;
}

export interface PayerBenefitDetails {
  covered?: boolean;
  copayAmount?: string | null;
  coinsurancePercentage?: string | null;
  deductibleAmount?: string | null;
  deductibleRemainingAmount?: string | null;
  annualLimit?: string | null;
  remainingAmount?: string | null;
  authRequired?: boolean | null;
  referralRequired?: boolean | null;
  currency?: string;
  sourceReference?: string;
  uncertainFields?: string[];
}

export interface PayerResult {
  records: PayerEligibilityRecord[];
  status: 'SUCCESS' | 'PENDING' | 'TIMEOUT' | 'FAILED';
  referenceId: string;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface PayerLookupPayload {
  patient: { fullName: string; emiratesId: string; dateOfBirth: string | null; gender: string | null };
  insurance: {
    payerId: string; memberId: string; policyNumber: string; networkId: string;
    effectiveDate: string | null; expiryDate: string | null;
    deductibleAmount: string | null; deductibleRemainingAmount: string | null;
    referralRequired: boolean | null;
  };
  dateOfService: string;
  services: string[];
}

export interface PayerAdapter {
  lookup(payload: PayerLookupPayload, requestId: string, scenario?: string): Promise<PayerResult>;
}
