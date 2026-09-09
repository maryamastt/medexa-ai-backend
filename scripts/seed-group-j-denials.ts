/**
 * Medexa Architectural Group J: Denial Appeal & Recovery Agent Seed Runner
 * Work Packages: WP-87 through WP-98
 *
 * Pure TypeScript Prisma seed script.
 * Seeds all 8 models using Prisma upsert:
 *   1. DenialCase (denial_case)
 *   2. Appeal (appeal)
 *   3. ComplaintCase (complaint_case)
 *   4. RecoveryCase (recovery_case)
 *   5. HicalReport (hical_report)
 *   6. EvidenceItem (evidence_item)
 *   7. AppealAssignment (appeal_assignment)
 *   8. DenialCaseHistory (denial_case_history)
 *
 * Usage:
 *   npx ts-node scripts/seed-group-j-denials.ts
 *   npm run seed:group-j
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://medexa:medexa@localhost:5432/medexa';

const pool = new Pool({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

export const GROUP_J_SEED_DATA = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "Medexa Group J Denial Appeal & Recovery Seed Data",
  "description": "Comprehensive self-consistent seed data for Architectural Group J covering WP-87 to WP-98 in NestJS format.",
  "metadata": {
    "group": "Group J - Denial Appeal & Recovery Agent",
    "workPackages": [
      "WP-87",
      "WP-88",
      "WP-89",
      "WP-90",
      "WP-91",
      "WP-92",
      "WP-93",
      "WP-94",
      "WP-95",
      "WP-96",
      "WP-97",
      "WP-98"
    ],
    "version": "1.0.0",
    "generatedAt": "2026-09-08T12:00:00.000Z",
    "region": "me-central-1 (UAE/DHA Dubai)",
    "modelsIncluded": [
      "DenialCase",
      "Appeal",
      "ComplaintCase",
      "RecoveryCase",
      "HicalReport",
      "EvidenceItem",
      "AppealAssignment",
      "DenialCaseHistory"
    ]
  },
  "prerequisites": {
    "tenants": [
      {
        "id": "11111111-1111-4111-8111-111111111111",
        "name": "Medexa Dubai Outpatient Hospital",
        "slug": "medexa-dubai-op",
        "status": "ACTIVE",
        "facilityLicense": "DHA-F-2025-0019",
        "region": "me-central-1",
        "settings": {
          "env": "local",
          "seed": "group_j"
        },
        "createdAt": "2025-10-01T08:00:00.000Z",
        "updatedAt": "2025-10-01T08:00:00.000Z"
      }
    ],
    "payers": [
      {
        "id": "d1111111-1111-4111-8111-111111111111",
        "payerCode": "DAMAN",
        "name": "Daman National Health Insurance",
        "license": "DHA-P-001",
        "type": "INSURANCE",
        "active": true
      },
      {
        "id": "d2222222-2222-4222-8222-222222222222",
        "payerCode": "AXA",
        "name": "AXA Insurance (Gulf)",
        "license": "DHA-P-002",
        "type": "INSURANCE",
        "active": true
      },
      {
        "id": "d3333333-3333-4333-8333-333333333333",
        "payerCode": "NEURON",
        "name": "Neuron Health Services",
        "license": "DHA-P-003",
        "type": "TPA",
        "active": true
      },
      {
        "id": "d4444444-4444-4444-8444-444444444444",
        "payerCode": "MSH",
        "name": "MSH International Dubai",
        "license": "DHA-P-004",
        "type": "TPA",
        "active": true
      },
      {
        "id": "d5555555-5555-4555-8555-555555555555",
        "payerCode": "SUKOON",
        "name": "Oman Insurance Company (Sukoon)",
        "license": "DHA-P-005",
        "type": "INSURANCE",
        "active": true
      }
    ],
    "denialCodes": [
      {
        "code": "AUTH-001",
        "description": "Prior authorization required and was not obtained before service",
        "family": "AUTH",
        "evidenceCategory": "Prior-authorization reference",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "MNEC-002",
        "description": "Service is not clinically indicated based on UAE clinical practice guidelines",
        "family": "MNEC",
        "evidenceCategory": "Clinical justification and notes",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "BENX-003",
        "description": "Annual benefit policy limit or session sublimit exceeded",
        "family": "BENX",
        "evidenceCategory": "Coverage schedule of benefits",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "CODE-004",
        "description": "Encounter type or diagnosis inconsistent with billed CPT procedure",
        "family": "CODE",
        "evidenceCategory": "Corrected coding sheet",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "DRG-005",
        "description": "Incorrect IR-DRG grouping or admission severity level code",
        "family": "DRG",
        "evidenceCategory": "Inpatient discharge summary",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "DOC-006",
        "description": "Mandatory clinical report or investigation results missing from submission",
        "family": "CODE",
        "evidenceCategory": "Diagnostic laboratory / radiology report",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "DUPL-007",
        "description": "Duplicate claim submission detected for service date",
        "family": "DUPL",
        "evidenceCategory": "Submission history log",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "ELIG-008",
        "description": "Patient coverage expired or beneficiary ineligible on service date",
        "family": "ELIG",
        "evidenceCategory": "Member eligibility card",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "PRCE-009",
        "description": "Pricing variance / underpayment against contractual fee schedule",
        "family": "PRCE",
        "evidenceCategory": "Contractual fee schedule exhibit",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "TIME-010",
        "description": "Claim submitted beyond 60-day timely filing window",
        "family": "TIME",
        "evidenceCategory": "Gateway transmission receipt",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "NCOV-011",
        "description": "Service code explicitly excluded under general policy terms",
        "family": "NCOV",
        "evidenceCategory": "Policy exclusion schedule",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      },
      {
        "code": "COPY-012",
        "description": "Co-payment / co-insurance deduction exceeds policy percentage",
        "family": "COPY",
        "evidenceCategory": "Patient co-pay receipt",
        "fwaFlag": false,
        "effectiveFrom": "2025-01-01T00:00:00.000Z"
      }
    ],
    "appUsers": [
      {
        "id": "33333333-3333-4333-8333-333333333333",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "cognitoSub": "reviewer-sara-al-marri",
        "email": "sara.almarri@medexa.ae",
        "displayName": "Sara Al Marri, MD",
        "role": "reviewer",
        "active": true
      }
    ],
    "patients": [
      {
        "id": "44444444-4444-4444-8444-444444444444",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "mrn": "MRN-DXB-2026-9041"
      }
    ],
    "consultationNotes": [
      {
        "id": "c1111111-1111-4111-8111-111111111111",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "noteRef": "NOTE-DXB-9001",
        "chiefComplaint": "Recurrent radicular lumbar pain refractory to conservative analgesia",
        "status": "FINALIZED"
      }
    ],
    "cases": [
      {
        "id": "c0000000-0000-0000-0000-000000000001",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "caseRef": "CAS-10029381",
        "payerId": "d1111111-1111-4111-8111-111111111111",
        "patientId": "44444444-4444-4444-8444-444444444444",
        "consultationNoteId": "c1111111-1111-4111-8111-111111111111",
        "serviceSummary": "MRI Lumbar Spine with Contrast",
        "workflowStep": "APPEAL",
        "riskLevel": "LOW",
        "readinessScore": 85,
        "agentDecision": "APPROVE",
        "agentExplanation": "Valid MRI referral on file",
        "slaMinutesRemaining": 1440,
        "status": "Pending",
        "submissionStatus": "Submitted",
        "billingStatus": "BILLED",
        "paymentStatus": "DENIED"
      },
      {
        "id": "c0000000-0000-0000-0000-000000000002",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "caseRef": "CAS-20048172",
        "payerId": "d2222222-2222-4222-8222-222222222222",
        "patientId": "44444444-4444-4444-8444-444444444444",
        "consultationNoteId": "c1111111-1111-4111-8111-111111111111",
        "serviceSummary": "Level 4 Complex Outpatient Consultation",
        "workflowStep": "APPEAL",
        "riskLevel": "MEDIUM",
        "readinessScore": 90,
        "agentDecision": "APPROVE",
        "agentExplanation": "Coding alignment verified against ICD-10 M54.5",
        "slaMinutesRemaining": 1200,
        "status": "Pending",
        "submissionStatus": "Submitted",
        "billingStatus": "BILLED",
        "paymentStatus": "DENIED"
      },
      {
        "id": "c0000000-0000-0000-0000-000000000003",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "caseRef": "CAS-30019284",
        "payerId": "d3333333-3333-4333-8333-333333333333",
        "patientId": "44444444-4444-4444-8444-444444444444",
        "consultationNoteId": "c1111111-1111-4111-8111-111111111111",
        "serviceSummary": "Physiotherapy Rehabilitation 6-Session Block",
        "workflowStep": "APPEAL",
        "riskLevel": "LOW",
        "readinessScore": 75,
        "agentDecision": "APPROVE",
        "agentExplanation": "Sublimit dispute under network schedule",
        "slaMinutesRemaining": 2880,
        "status": "Pending",
        "submissionStatus": "Submitted",
        "billingStatus": "BILLED",
        "paymentStatus": "DENIED"
      },
      {
        "id": "c0000000-0000-0000-0000-000000000004",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "caseRef": "CAS-40082195",
        "payerId": "d1111111-1111-4111-8111-111111111111",
        "patientId": "44444444-4444-4444-8444-444444444444",
        "consultationNoteId": "c1111111-1111-4111-8111-111111111111",
        "serviceSummary": "Diagnostic Polysomnography Sleep Study",
        "workflowStep": "APPEAL",
        "riskLevel": "LOW",
        "readinessScore": 95,
        "agentDecision": "APPROVE",
        "agentExplanation": "STOP-BANG score 6 documented",
        "slaMinutesRemaining": 0,
        "status": "Reconciled",
        "submissionStatus": "Submitted",
        "billingStatus": "BILLED",
        "paymentStatus": "PAID"
      },
      {
        "id": "c0000000-0000-0000-0000-000000000005",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "caseRef": "CAS-50091823",
        "payerId": "d4444444-4444-4444-8444-444444444444",
        "patientId": "44444444-4444-4444-8444-444444444444",
        "consultationNoteId": "c1111111-1111-4111-8111-111111111111",
        "serviceSummary": "Endoscopic Sinus Surgery with Septoplasty",
        "workflowStep": "APPEAL",
        "riskLevel": "HIGH",
        "readinessScore": 60,
        "agentDecision": "OVERRIDE",
        "agentExplanation": "Pre-op CT sinus scan missing from chart",
        "slaMinutesRemaining": 0,
        "status": "Denied",
        "submissionStatus": "Submitted",
        "billingStatus": "BILLED",
        "paymentStatus": "DENIED"
      },
      {
        "id": "c0000000-0000-0000-0000-000000000006",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "caseRef": "CAS-60018274",
        "payerId": "d1111111-1111-4111-8111-111111111111",
        "patientId": "44444444-4444-4444-8444-444444444444",
        "consultationNoteId": "c1111111-1111-4111-8111-111111111111",
        "serviceSummary": "Total Knee Arthroplasty with Computer Navigation",
        "workflowStep": "APPEAL",
        "riskLevel": "CRITICAL",
        "readinessScore": 85,
        "agentDecision": "ESCALATE",
        "agentExplanation": "Suspected repetitive unbundling / FWA flag",
        "slaMinutesRemaining": 4320,
        "status": "Pending",
        "submissionStatus": "Submitted",
        "billingStatus": "BILLED",
        "paymentStatus": "DENIED"
      },
      {
        "id": "c0000000-0000-0000-0000-000000000007",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "caseRef": "CAS-70028192",
        "payerId": "d3333333-3333-4333-8333-333333333333",
        "patientId": "44444444-4444-4444-8444-444444444444",
        "consultationNoteId": "c1111111-1111-4111-8111-111111111111",
        "serviceSummary": "Cardiovascular Stent Placement Intervention",
        "workflowStep": "APPEAL",
        "riskLevel": "HIGH",
        "readinessScore": 80,
        "agentDecision": "APPROVE",
        "agentExplanation": "Adjudication deadline breached by payer",
        "slaMinutesRemaining": -2880,
        "status": "Pending",
        "submissionStatus": "Submitted",
        "billingStatus": "BILLED",
        "paymentStatus": "DENIED"
      }
    ]
  },
  "DenialCase": [
    {
      "id": "10000000-0000-0000-0000-000000000001",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000001",
      "claimId": "CLM-10029381",
      "payerId": "d1111111-1111-4111-8111-111111111111",
      "denialCodeId": "AUTH-001",
      "rootCause": "AUTHORIZATION",
      "amountAed": 2760,
      "deadlineAt": "2026-03-25T18:00:00.000Z",
      "winnability": 75,
      "status": "DRAFT",
      "appealDraft": "Rebuttal draft: Prior approval was requested under ref PA-DXB-9812 with emergency triage addendum. DHA Rule REG-WRONGFUL-APPROVAL-REFUSAL applies.",
      "urgencyScore": 60,
      "winnabilityScore": 75,
      "priorityRank": 67.5,
      "valueAtStake": 2760,
      "transactionReference": null,
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-02-23T09:15:00.000Z",
      "updatedAt": "2026-02-23T09:15:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000002",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000002",
      "claimId": "CLM-20048172",
      "payerId": "d2222222-2222-4222-8222-222222222222",
      "denialCodeId": "CODE-004",
      "rootCause": "CODING",
      "amountAed": 5200,
      "deadlineAt": "2026-03-20T18:00:00.000Z",
      "winnability": 82,
      "status": "SUBMITTED",
      "appealDraft": "Formal appeal submitted via eClaimLink EDI. Cross-referenced CPT 99214 with primary diagnosis M54.50.",
      "urgencyScore": 65,
      "winnabilityScore": 82,
      "priorityRank": 72.1,
      "valueAtStake": 5200,
      "transactionReference": "TXN-APL-20260224-002",
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-20T10:30:00.000Z",
      "updatedAt": "2026-02-24T11:00:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000003",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000003",
      "claimId": "CLM-30019284",
      "payerId": "d3333333-3333-4333-8333-333333333333",
      "denialCodeId": "BENX-003",
      "rootCause": "BENEFIT_LIMIT",
      "amountAed": 1850,
      "deadlineAt": "2026-03-18T18:00:00.000Z",
      "winnability": 55,
      "status": "PENDING",
      "appealDraft": "Submitted appeal contesting annual sublimit exhaustion. Policy rider exhibits renewed fiscal tier as of Jan 2026.",
      "urgencyScore": 70,
      "winnabilityScore": 55,
      "priorityRank": 62,
      "valueAtStake": 1850,
      "transactionReference": "TXN-APL-20260222-003",
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-18T14:00:00.000Z",
      "updatedAt": "2026-02-22T09:30:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000004",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000004",
      "claimId": "CLM-40082195",
      "payerId": "d1111111-1111-4111-8111-111111111111",
      "denialCodeId": "MNEC-002",
      "rootCause": "MEDICAL_NECESSITY",
      "amountAed": 4100,
      "deadlineAt": "2026-02-10T18:00:00.000Z",
      "winnability": 90,
      "status": "WON",
      "appealDraft": "Overturned: Payer approved counter-argument citing clinical sleep trial documentation and STOP-BANG score 6.",
      "urgencyScore": 10,
      "winnabilityScore": 90,
      "priorityRank": 85,
      "valueAtStake": 4100,
      "transactionReference": "TXN-APL-20260125-004",
      "outcomeStatus": "WON",
      "outcomeAmount": 4100,
      "timeToResolution": 8,
      "impactRoi": 4.1,
      "decidedAt": "2026-02-02T16:00:00.000Z",
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-20T08:00:00.000Z",
      "updatedAt": "2026-02-02T16:00:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000005",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000005",
      "claimId": "CLM-50091823",
      "payerId": "d4444444-4444-4444-8444-444444444444",
      "denialCodeId": "DOC-006",
      "rootCause": "DOCUMENTATION",
      "amountAed": 1320,
      "deadlineAt": "2026-02-05T18:00:00.000Z",
      "winnability": 25,
      "status": "LOST",
      "appealDraft": "Lost on second round: Sinus coronal CT imaging not submitted within 30-day adjudication window.",
      "urgencyScore": 0,
      "winnabilityScore": 25,
      "priorityRank": 20,
      "valueAtStake": 1320,
      "transactionReference": "TXN-APL-20260126-005",
      "outcomeStatus": "LOST",
      "outcomeAmount": 0,
      "timeToResolution": 12,
      "impactRoi": 0,
      "decidedAt": "2026-02-08T11:30:00.000Z",
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-22T11:00:00.000Z",
      "updatedAt": "2026-02-08T11:30:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000006",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000006",
      "claimId": "CLM-60018274",
      "payerId": "d1111111-1111-4111-8111-111111111111",
      "denialCodeId": "AUTH-001",
      "rootCause": "AUTHORIZATION",
      "amountAed": 68500,
      "deadlineAt": "2026-03-30T18:00:00.000Z",
      "winnability": 35,
      "status": "ESCALATED",
      "appealDraft": "Escalated to Chief Medical Compliance Officer: Claim amount 68,500 AED exceeds high-value threshold (50,000 AED). Repetitive surgical hardware unbundling flagged under FWA protocol.",
      "urgencyScore": 95,
      "winnabilityScore": 35,
      "priorityRank": 91,
      "valueAtStake": 68500,
      "transactionReference": "TXN-APL-20260225-006",
      "outcomeStatus": "ESCALATED",
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": true,
      "hicalReference": "HICAL-DHIC-20260301-001",
      "hicalFiledAt": "2026-03-01T10:00:00.000Z",
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-24T15:00:00.000Z",
      "updatedAt": "2026-03-01T10:00:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000007",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000007",
      "claimId": "CLM-70028192",
      "payerId": "d3333333-3333-4333-8333-333333333333",
      "denialCodeId": "MNEC-002",
      "rootCause": "MEDICAL_NECESSITY",
      "amountAed": 18400,
      "deadlineAt": "2026-02-15T18:00:00.000Z",
      "winnability": 80,
      "status": "PENDING",
      "appealDraft": "Urgent follow-up: Statutory 30-day adjudication deadline expired on 2026-02-15. Penalty clause invoked under Exec Council Res 7/2016.",
      "urgencyScore": 100,
      "winnabilityScore": 80,
      "priorityRank": 94,
      "valueAtStake": 18400,
      "transactionReference": "TXN-APL-20260115-007",
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-10T12:00:00.000Z",
      "updatedAt": "2026-02-16T09:00:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000008",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000001",
      "claimId": "CLM-80019283",
      "payerId": "d1111111-1111-4111-8111-111111111111",
      "denialCodeId": "PRCE-009",
      "rootCause": "PRICING",
      "amountAed": 4500,
      "deadlineAt": "2026-03-28T18:00:00.000Z",
      "winnability": 80,
      "status": "DRAFT",
      "appealDraft": "Reconciliation-routed underpayment appeal: Contract fee schedule specifies 10,000 AED; payer remitted 5,500 AED (4,500 AED shortfall).",
      "urgencyScore": 85,
      "winnabilityScore": 80,
      "priorityRank": 81,
      "valueAtStake": 4500,
      "transactionReference": null,
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "reconciliation-agent",
      "updatedBy": "reconciliation-agent",
      "createdAt": "2026-02-28T10:00:00.000Z",
      "updatedAt": "2026-02-28T10:00:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000009",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000002",
      "claimId": "CLM-90028173",
      "payerId": "d2222222-2222-4222-8222-222222222222",
      "denialCodeId": "DUPL-007",
      "rootCause": "DUPLICATE",
      "amountAed": 1200,
      "deadlineAt": "2026-03-25T18:00:00.000Z",
      "winnability": 70,
      "status": "DRAFT",
      "appealDraft": "Duplicate claim dispute: Encounters occurred on distinct dates (Feb 12 vs Feb 18).",
      "urgencyScore": 60,
      "winnabilityScore": 70,
      "priorityRank": 56,
      "valueAtStake": 1200,
      "transactionReference": null,
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-02-26T14:00:00.000Z",
      "updatedAt": "2026-02-26T14:00:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000010",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000003",
      "claimId": "CLM-10039284",
      "payerId": "d3333333-3333-4333-8333-333333333333",
      "denialCodeId": "ELIG-008",
      "rootCause": "ELIGIBILITY",
      "amountAed": 800,
      "deadlineAt": "2026-04-01T18:00:00.000Z",
      "winnability": 40,
      "status": "DRAFT",
      "appealDraft": "Eligibility verification appeal: Member policy active through 2026-12-31.",
      "urgencyScore": 40,
      "winnabilityScore": 40,
      "priorityRank": 34,
      "valueAtStake": 800,
      "transactionReference": null,
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-03-01T11:00:00.000Z",
      "updatedAt": "2026-03-01T11:00:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000011",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000004",
      "claimId": "CLM-11048295",
      "payerId": "d4444444-4444-4444-8444-444444444444",
      "denialCodeId": "TIME-010",
      "rootCause": "TIMELY_FILING",
      "amountAed": 9500,
      "deadlineAt": "2026-03-12T18:00:00.000Z",
      "winnability": 50,
      "status": "SUBMITTED",
      "appealDraft": "Timely filing appeal: Electronic submission batch ACK receipt confirmed within 45 days of service.",
      "urgencyScore": 95,
      "winnabilityScore": 50,
      "priorityRank": 75.5,
      "valueAtStake": 9500,
      "transactionReference": "TXN-APL-20260302-011",
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-10T09:00:00.000Z",
      "updatedAt": "2026-03-02T14:00:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000012",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000005",
      "claimId": "CLM-12059384",
      "payerId": "d5555555-5555-4555-8555-555555555555",
      "denialCodeId": "NCOV-011",
      "rootCause": "NON_COVERED",
      "amountAed": 3100,
      "deadlineAt": "2026-04-05T18:00:00.000Z",
      "winnability": 30,
      "status": "DRAFT",
      "appealDraft": "Non-covered service appeal: Procedure covered under amended DHA mandatory outpatient benefits tier 2026.",
      "urgencyScore": 30,
      "winnabilityScore": 30,
      "priorityRank": 36,
      "valueAtStake": 3100,
      "transactionReference": null,
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-03-02T16:00:00.000Z",
      "updatedAt": "2026-03-02T16:00:00.000Z"
    },
    {
      "id": "10000000-0000-0000-0000-000000000013",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000006",
      "claimId": "CLM-13069475",
      "payerId": "d1111111-1111-4111-8111-111111111111",
      "denialCodeId": "COPY-012",
      "rootCause": "COPAY",
      "amountAed": 2200,
      "deadlineAt": "2026-03-22T18:00:00.000Z",
      "winnability": 65,
      "status": "PENDING",
      "appealDraft": "Copay deduction dispute: Max copay cap of 200 AED per visit applies under member plan.",
      "urgencyScore": 55,
      "winnabilityScore": 65,
      "priorityRank": 54.2,
      "valueAtStake": 2200,
      "transactionReference": "TXN-APL-20260228-013",
      "outcomeStatus": null,
      "outcomeAmount": null,
      "timeToResolution": null,
      "impactRoi": null,
      "decidedAt": null,
      "fwaFlag": false,
      "hicalReference": null,
      "hicalFiledAt": null,
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-22T10:00:00.000Z",
      "updatedAt": "2026-02-28T09:00:00.000Z"
    }
  ],
  "Appeal": [
    {
      "id": "20000000-0000-0000-0000-000000000001",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000001",
      "status": "DRAFT",
      "draftedBy": "agent",
      "evidence": [
        {
          "type": "CLINICAL",
          "citation": "Encounter Note #NOTE-DXB-9001"
        },
        {
          "type": "REGULATORY",
          "citation": "DHA Rule ECL-AUTH-042"
        }
      ],
      "regulatoryCitation": "DHA Rule ECL-AUTH-042: Emergency stabilization and diagnostic imaging prior authorization relief",
      "urgencyScore": 60,
      "valueScore": 30,
      "winnabilityScore": 75,
      "priorityScore": 54,
      "appealDraft": "Draft appeal letter body: Rebuttal for CLM-10029381 under DHA Rule ECL-AUTH-042.",
      "transactionReference": null,
      "submittedAt": null,
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-02-23T09:20:00.000Z",
      "updatedAt": "2026-02-23T09:20:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000002",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000002",
      "status": "SUBMITTED",
      "draftedBy": "human",
      "evidence": [
        {
          "type": "CLINICAL",
          "citation": "Clinical specialty assessment"
        },
        {
          "type": "CODING",
          "citation": "Corrected Coding Sheet 99214"
        }
      ],
      "regulatoryCitation": "DHA eClaim Circular 2024/09: E/M complexity level correlation guidelines",
      "urgencyScore": 65,
      "valueScore": 45,
      "winnabilityScore": 82,
      "priorityScore": 62.4,
      "appealDraft": "Submitted formal letter to AXA Insurance regarding CPT 99214 concordance.",
      "transactionReference": "TXN-APL-20260224-002",
      "submittedAt": "2026-02-24T11:00:00.000Z",
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-20T11:00:00.000Z",
      "updatedAt": "2026-02-24T11:00:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000003",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000003",
      "status": "PENDING",
      "draftedBy": "human",
      "evidence": [
        {
          "type": "COVERAGE",
          "citation": "Schedule of Benefits Tier 1"
        },
        {
          "type": "CLINICAL",
          "citation": "Physiotherapy progress notes"
        }
      ],
      "regulatoryCitation": "Exec Council Resolution 7/2016 item 19: Annual benefit computation standards",
      "urgencyScore": 70,
      "valueScore": 25,
      "winnabilityScore": 55,
      "priorityScore": 53.5,
      "appealDraft": "Pending reconsideration from Neuron on annual rehabilitation session allowance.",
      "transactionReference": "TXN-APL-20260222-003",
      "submittedAt": "2026-02-22T09:30:00.000Z",
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-18T14:10:00.000Z",
      "updatedAt": "2026-02-22T09:30:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000004",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000004",
      "status": "WON",
      "draftedBy": "agent",
      "evidence": [
        {
          "type": "CLINICAL",
          "citation": "STOP-BANG questionnaire score 6"
        },
        {
          "type": "TRANSCRIPT",
          "citation": "Ambient Scribe consultation excerpt"
        }
      ],
      "regulatoryCitation": "DHA Clinical Practice Guideline #CPG-2025-08: Obstructive Sleep Apnea evaluation",
      "urgencyScore": 10,
      "valueScore": 40,
      "winnabilityScore": 90,
      "priorityScore": 35,
      "appealDraft": "Overturned: Full recovery credited to provider remittance account.",
      "transactionReference": "TXN-APL-20260125-004",
      "submittedAt": "2026-01-25T10:00:00.000Z",
      "outcomeStatus": "WON",
      "outcomeAt": "2026-02-02T16:00:00.000Z",
      "recoveredAed": 4100,
      "timeToResolution": 8,
      "impactRoi": 4.1,
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-20T08:30:00.000Z",
      "updatedAt": "2026-02-02T16:00:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000005",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000005",
      "status": "LOST",
      "draftedBy": "agent",
      "evidence": [
        {
          "type": "CLINICAL",
          "citation": "ENT Clinic physical exam"
        }
      ],
      "regulatoryCitation": "DHA Claims Procedure Regulation 2024 §4.2: Timely diagnostic attachment window",
      "urgencyScore": 0,
      "valueScore": 15,
      "winnabilityScore": 25,
      "priorityScore": 9.5,
      "appealDraft": "Lost: Payer upheld denial due to omission of coronal sinus CT scan within 30 days.",
      "transactionReference": "TXN-APL-20260126-005",
      "submittedAt": "2026-01-26T14:00:00.000Z",
      "outcomeStatus": "LOST",
      "outcomeAt": "2026-02-08T11:30:00.000Z",
      "recoveredAed": 0,
      "timeToResolution": 12,
      "impactRoi": 0,
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-22T11:30:00.000Z",
      "updatedAt": "2026-02-08T11:30:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000006",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000006",
      "status": "SUBMITTED",
      "draftedBy": "human",
      "evidence": [
        {
          "type": "CLINICAL",
          "citation": "Orthopedic operative report"
        },
        {
          "type": "REGULATORY",
          "citation": "Law 11/2013 on Health Insurance"
        }
      ],
      "regulatoryCitation": "UAE Federal Law 11/2013 & DHIC Mandate on Unbundled High-Value Arthroplasty",
      "urgencyScore": 95,
      "valueScore": 100,
      "winnabilityScore": 35,
      "priorityScore": 84.5,
      "appealDraft": "Formal escalation submitted under compliance review: High value 68,500 AED with companion HICAL filing.",
      "transactionReference": "TXN-APL-20260225-006",
      "submittedAt": "2026-02-25T10:00:00.000Z",
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-24T15:30:00.000Z",
      "updatedAt": "2026-02-25T10:00:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000007",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000007",
      "status": "PENDING",
      "draftedBy": "human",
      "evidence": [
        {
          "type": "CLINICAL",
          "citation": "Angiography report and stent serial numbers"
        }
      ],
      "regulatoryCitation": "DHA Resolution 2025/11: Strict 30-day turnaround on interventional cardiology adjudication",
      "urgencyScore": 100,
      "valueScore": 85,
      "winnabilityScore": 80,
      "priorityScore": 91.5,
      "appealDraft": "Adjudication breach formal warning issued to Neuron; penalty statutory accrual initiated.",
      "transactionReference": "TXN-APL-20260115-007",
      "submittedAt": "2026-01-15T16:00:00.000Z",
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-11T09:00:00.000Z",
      "updatedAt": "2026-01-15T16:00:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000008",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000008",
      "status": "DRAFT",
      "draftedBy": "agent",
      "evidence": [
        {
          "type": "FINANCIAL",
          "citation": "Contractual Fee Schedule Annex 3"
        }
      ],
      "regulatoryCitation": "DHA Payment Regulation §14: Mandatory contract fee schedule compliance",
      "urgencyScore": 85,
      "valueScore": 75,
      "winnabilityScore": 80,
      "priorityScore": 81.0,
      "appealDraft": "Reconciliation-routed underpayment appeal: Contract fee schedule specifies 10,000 AED; payer remitted 5,500 AED (4,500 AED shortfall).",
      "transactionReference": null,
      "submittedAt": null,
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "reconciliation-agent",
      "updatedBy": "reconciliation-agent",
      "createdAt": "2026-02-28T10:00:00.000Z",
      "updatedAt": "2026-02-28T10:00:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000009",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000009",
      "status": "DRAFT",
      "draftedBy": "agent",
      "evidence": [
        {
          "type": "ADMINISTRATIVE",
          "citation": "Encounter logs for Feb 12 and Feb 18"
        }
      ],
      "regulatoryCitation": "eClaim Submission Rule §5: Distinct service date verification",
      "urgencyScore": 60,
      "valueScore": 40,
      "winnabilityScore": 70,
      "priorityScore": 56.0,
      "appealDraft": "Duplicate claim dispute: Encounters occurred on distinct dates (Feb 12 vs Feb 18).",
      "transactionReference": null,
      "submittedAt": null,
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-02-26T14:00:00.000Z",
      "updatedAt": "2026-02-26T14:00:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000010",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000010",
      "status": "DRAFT",
      "draftedBy": "agent",
      "evidence": [
        {
          "type": "ELIGIBILITY",
          "citation": "Insurance Card DXB-9041-A"
        }
      ],
      "regulatoryCitation": "DHA Beneficiary Protection Circular 2025/02",
      "urgencyScore": 40,
      "valueScore": 20,
      "winnabilityScore": 40,
      "priorityScore": 34.0,
      "appealDraft": "Eligibility verification appeal: Member policy active through 2026-12-31.",
      "transactionReference": null,
      "submittedAt": null,
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-03-01T11:00:00.000Z",
      "updatedAt": "2026-03-01T11:00:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000011",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000011",
      "status": "SUBMITTED",
      "draftedBy": "human",
      "evidence": [
        {
          "type": "GATEWAY",
          "citation": "DHPO Batch ACK #88192"
        }
      ],
      "regulatoryCitation": "DHA Timely Filing Rule: 60-day initial submission window",
      "urgencyScore": 95,
      "valueScore": 60,
      "winnabilityScore": 50,
      "priorityScore": 75.5,
      "appealDraft": "Timely filing appeal: Electronic submission batch ACK receipt confirmed within 45 days of service.",
      "transactionReference": "TXN-APL-20260302-011",
      "submittedAt": "2026-03-02T14:00:00.000Z",
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-10T09:00:00.000Z",
      "updatedAt": "2026-03-02T14:00:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000012",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000012",
      "status": "DRAFT",
      "draftedBy": "agent",
      "evidence": [
        {
          "type": "POLICY",
          "citation": "DHA Mandatory Benefit Schedule 2026"
        }
      ],
      "regulatoryCitation": "DHA Executive Resolution 2026 §8: Non-covered service exceptions",
      "urgencyScore": 30,
      "valueScore": 50,
      "winnabilityScore": 30,
      "priorityScore": 36.0,
      "appealDraft": "Non-covered service appeal: Procedure covered under amended DHA mandatory outpatient benefits tier 2026.",
      "transactionReference": null,
      "submittedAt": null,
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-03-02T16:00:00.000Z",
      "updatedAt": "2026-03-02T16:00:00.000Z"
    },
    {
      "id": "20000000-0000-0000-0000-000000000013",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000013",
      "status": "PENDING",
      "draftedBy": "agent",
      "evidence": [
        {
          "type": "RECEIPT",
          "citation": "Patient Co-payment Receipt #2026-99"
        }
      ],
      "regulatoryCitation": "DHA Co-payment Regulation §4",
      "urgencyScore": 55,
      "valueScore": 45,
      "winnabilityScore": 65,
      "priorityScore": 54.2,
      "appealDraft": "Copay deduction dispute: Max copay cap of 200 AED per visit applies under member plan.",
      "transactionReference": "TXN-APL-20260228-013",
      "submittedAt": "2026-02-28T09:00:00.000Z",
      "outcomeStatus": null,
      "outcomeAt": null,
      "recoveredAed": null,
      "timeToResolution": null,
      "impactRoi": null,
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-22T10:00:00.000Z",
      "updatedAt": "2026-02-28T09:00:00.000Z"
    }
  ],
  "ComplaintCase": [
    {
      "id": "30000000-0000-0000-0000-000000000001",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000001",
      "category": "Denial of coverage",
      "detail": "Patient Saif Al Dhaheri disputes Daman pre-authorization refusal on spinal MRI procedure; pre-auth requested in urgent triage.",
      "status": "LOGGED",
      "intakeSource": "MANUAL",
      "deadlineAt": "2026-03-15T18:00:00.000Z",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-23T10:00:00.000Z",
      "updatedAt": "2026-02-23T10:00:00.000Z"
    },
    {
      "id": "30000000-0000-0000-0000-000000000002",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000002",
      "category": "Delay in process",
      "detail": "DHIC referral: Beneficiary reports AXA exceeded statutory 15-day dispute window on claim CLM-20048172 with no written determination.",
      "status": "UNDER_REVIEW",
      "intakeSource": "DHIC",
      "deadlineAt": "2026-03-08T18:00:00.000Z",
      "createdBy": "system-dhic",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-15T11:30:00.000Z",
      "updatedAt": "2026-02-20T14:00:00.000Z"
    },
    {
      "id": "30000000-0000-0000-0000-000000000003",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000003",
      "category": "Policy terms change",
      "detail": "Member complaint regarding unnotified physiotherapy sublimit change mid-policy year. Insurer agreed to restore pre-alteration tier.",
      "status": "DETERMINED",
      "intakeSource": "MANUAL",
      "deadlineAt": "2026-02-20T18:00:00.000Z",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-01T09:00:00.000Z",
      "updatedAt": "2026-02-18T16:30:00.000Z"
    },
    {
      "id": "30000000-0000-0000-0000-000000000004",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000005",
      "category": "Rejection of claim",
      "detail": "Internal appeal lost on sinus surgical documentation; complainant formally escalated grievance to DHIC Disciplinary Committee.",
      "status": "ESCALATED_TO_GRIEVANCE",
      "intakeSource": "DHIC",
      "deadlineAt": "2026-03-10T18:00:00.000Z",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-10T12:00:00.000Z",
      "updatedAt": "2026-02-22T15:45:00.000Z"
    },
    {
      "id": "30000000-0000-0000-0000-000000000005",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": null,
      "category": "Rejection of claim",
      "detail": "Dispute regarding 2024 outpatient clinic rejection. Incident date: 2024-11-10; filed on 2026-02-14. Inadmissible under 1-year statute of limitations (DHA PD Complaints §3).",
      "status": "INADMISSIBLE",
      "intakeSource": "DHIC",
      "deadlineAt": "2026-02-14T18:00:00.000Z",
      "createdBy": "system-dhic",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-14T14:00:00.000Z",
      "updatedAt": "2026-02-14T14:05:00.000Z"
    }
  ],
  "RecoveryCase": [
    {
      "id": "40000000-0000-0000-0000-000000000001",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000001",
      "reason": "ON_SITE_AUDIT",
      "subrogationTarget": null,
      "status": "FLAGGED",
      "amountAed": 8400,
      "fwaFlag": false,
      "hicalRequired": false,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-10T09:00:00.000Z",
      "updatedAt": "2026-02-10T09:00:00.000Z"
    },
    {
      "id": "40000000-0000-0000-0000-000000000002",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000002",
      "reason": "CODING_ERROR",
      "subrogationTarget": null,
      "status": "UNDER_AUDIT",
      "amountAed": 3200,
      "fwaFlag": false,
      "hicalRequired": false,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-12T11:30:00.000Z",
      "updatedAt": "2026-02-14T16:00:00.000Z"
    },
    {
      "id": "40000000-0000-0000-0000-000000000003",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000003",
      "reason": "OVERBILLING",
      "subrogationTarget": null,
      "status": "RECOVERY_DEMANDED",
      "amountAed": 14800,
      "fwaFlag": true,
      "hicalRequired": true,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-05T14:00:00.000Z",
      "updatedAt": "2026-02-16T10:20:00.000Z"
    },
    {
      "id": "40000000-0000-0000-0000-000000000004",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000004",
      "reason": "DUPLICATE_BILLING",
      "subrogationTarget": null,
      "status": "RECOVERED",
      "amountAed": 1250,
      "fwaFlag": false,
      "hicalRequired": false,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-18T10:00:00.000Z",
      "updatedAt": "2026-02-01T15:00:00.000Z"
    },
    {
      "id": "40000000-0000-0000-0000-000000000005",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000005",
      "reason": "SUBROGATION",
      "subrogationTarget": "Motor policy",
      "status": "DISPUTED",
      "amountAed": 18900,
      "fwaFlag": false,
      "hicalRequired": false,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-25T12:00:00.000Z",
      "updatedAt": "2026-02-18T09:15:00.000Z"
    },
    {
      "id": "40000000-0000-0000-0000-000000000006",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": null,
      "reason": "OVERBILLING",
      "subrogationTarget": null,
      "status": "CLOSED",
      "amountAed": 8500,
      "fwaFlag": false,
      "hicalRequired": false,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-10T08:30:00.000Z",
      "updatedAt": "2026-02-12T17:00:00.000Z"
    },
    {
      "id": "40000000-0000-0000-0000-000000000007",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "caseId": "c0000000-0000-0000-0000-000000000006",
      "reason": "SUBROGATION",
      "subrogationTarget": "Workmen compensation",
      "status": "UNDER_AUDIT",
      "amountAed": 58000,
      "fwaFlag": true,
      "hicalRequired": true,
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-24T16:00:00.000Z",
      "updatedAt": "2026-02-28T11:30:00.000Z"
    }
  ],
  "HicalReport": [
    {
      "id": "50000000-0000-0000-0000-000000000001",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "recoveryCaseId": "40000000-0000-0000-0000-000000000007",
      "denialCaseId": "10000000-0000-0000-0000-000000000006",
      "reportRef": "HICAL-DHIC-20260301-001",
      "submittedTo": "DHIC",
      "lawReference": "Law 11/2013",
      "filedAt": "2026-03-01T10:00:00.000Z",
      "status": "FILED",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-03-01T09:30:00.000Z",
      "updatedAt": "2026-03-01T10:00:00.000Z"
    },
    {
      "id": "50000000-0000-0000-0000-000000000002",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "recoveryCaseId": "40000000-0000-0000-0000-000000000003",
      "denialCaseId": "10000000-0000-0000-0000-000000000001",
      "reportRef": "HICAL-DHIC-20260216-002",
      "submittedTo": "DHIC",
      "lawReference": "Law 11/2013",
      "filedAt": "2026-02-16T11:15:00.000Z",
      "status": "FILED",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-16T10:00:00.000Z",
      "updatedAt": "2026-02-16T11:15:00.000Z"
    },
    {
      "id": "50000000-0000-0000-0000-000000000003",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "recoveryCaseId": "40000000-0000-0000-0000-000000000005",
      "denialCaseId": "10000000-0000-0000-0000-000000000007",
      "reportRef": "HICAL-DHIC-20260220-003",
      "submittedTo": "DHIC",
      "lawReference": "Law 11/2013",
      "filedAt": "2026-02-20T14:00:00.000Z",
      "status": "FILED",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-20T13:00:00.000Z",
      "updatedAt": "2026-02-20T14:00:00.000Z"
    }
  ],
  "EvidenceItem": [
    {
      "id": "60000000-0000-0000-0000-000000000001",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000001",
      "evidenceType": "CLINICAL",
      "sourceType": "ENCOUNTER",
      "sourceId": "NOTE-DXB-9001",
      "citation": "Consultation Note: Severe lumbosacral pain radiating down left L5 dermatome; progressive neurological deficit noted.",
      "relevanceScore": 94.5,
      "extractedAt": "2026-02-23T09:18:00.000Z",
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-02-23T09:18:00.000Z",
      "updatedAt": "2026-02-23T09:18:00.000Z"
    },
    {
      "id": "60000000-0000-0000-0000-000000000002",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000001",
      "evidenceType": "COVERAGE",
      "sourceType": "POLICY",
      "sourceId": "PA-DXB-9812",
      "citation": "Prior Authorization Portal Log: Emergency expedited prior approval ticket submitted 2026-01-10 08:30 UTC.",
      "relevanceScore": 89,
      "extractedAt": "2026-02-23T09:19:00.000Z",
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-02-23T09:19:00.000Z",
      "updatedAt": "2026-02-23T09:19:00.000Z"
    },
    {
      "id": "60000000-0000-0000-0000-000000000003",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000004",
      "evidenceType": "REGULATORY",
      "sourceType": "RULE",
      "sourceId": "REG-CLAIMS-PROCEDURE-COMPLIANCE",
      "citation": "DHA Clinical Practice Guideline #CPG-2025-08: Polysomnography indicated when STOP-BANG score >= 5.",
      "relevanceScore": 98,
      "extractedAt": "2026-01-20T08:25:00.000Z",
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-01-20T08:25:00.000Z",
      "updatedAt": "2026-01-20T08:25:00.000Z"
    },
    {
      "id": "60000000-0000-0000-0000-000000000004",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000004",
      "evidenceType": "TRANSCRIPT",
      "sourceType": "SCRIBE_SESSION",
      "sourceId": "SCR-2026-0118-01",
      "citation": "Clinician ambient audio recording: Verified witnessed apneas 4x nightly and Epworth Sleepiness Scale score 16.",
      "relevanceScore": 92,
      "extractedAt": "2026-01-20T08:26:00.000Z",
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-01-20T08:26:00.000Z",
      "updatedAt": "2026-01-20T08:26:00.000Z"
    },
    {
      "id": "60000000-0000-0000-0000-000000000005",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000006",
      "evidenceType": "CLINICAL",
      "sourceType": "ENCOUNTER",
      "sourceId": "OPR-DXB-2026-44",
      "citation": "Detailed surgical operative log: Stryker Triathlon Total Knee System barcode verification and intraoperative alignment telemetry.",
      "relevanceScore": 96,
      "extractedAt": "2026-02-24T15:15:00.000Z",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-24T15:15:00.000Z",
      "updatedAt": "2026-02-24T15:15:00.000Z"
    }
  ],
  "AppealAssignment": [
    {
      "id": "70000000-0000-0000-0000-000000000001",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000001",
      "assignedReviewerId": "33333333-3333-4333-8333-333333333333",
      "assignmentDate": "2026-02-23T09:25:00.000Z",
      "assignmentReason": "Standard Routing: Outpatient diagnostic prior authorization review",
      "status": "ASSIGNED",
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-02-23T09:25:00.000Z",
      "updatedAt": "2026-02-23T09:25:00.000Z"
    },
    {
      "id": "70000000-0000-0000-0000-000000000002",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000002",
      "assignedReviewerId": "33333333-3333-4333-8333-333333333333",
      "assignmentDate": "2026-02-20T10:45:00.000Z",
      "assignmentReason": "Routed to Coding Specialist: E/M code complexity validation against documentation",
      "status": "IN_REVIEW",
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-20T10:45:00.000Z",
      "updatedAt": "2026-02-20T10:45:00.000Z"
    },
    {
      "id": "70000000-0000-0000-0000-000000000003",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000003",
      "assignedReviewerId": "33333333-3333-4333-8333-333333333333",
      "assignmentDate": "2026-02-18T14:20:00.000Z",
      "assignmentReason": "Routed to Benefit & Auth Specialist: Network policy sublimit schedule reconciliation",
      "status": "IN_REVIEW",
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-18T14:20:00.000Z",
      "updatedAt": "2026-02-18T14:20:00.000Z"
    },
    {
      "id": "70000000-0000-0000-0000-000000000004",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000004",
      "assignedReviewerId": "33333333-3333-4333-8333-333333333333",
      "assignmentDate": "2026-01-20T08:35:00.000Z",
      "assignmentReason": "Routed to Medical Director: Polysomnography medical necessity dispute",
      "status": "COMPLETED",
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-20T08:35:00.000Z",
      "updatedAt": "2026-02-02T16:00:00.000Z"
    },
    {
      "id": "70000000-0000-0000-0000-000000000005",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000006",
      "assignedReviewerId": "33333333-3333-4333-8333-333333333333",
      "assignmentDate": "2026-02-24T15:40:00.000Z",
      "assignmentReason": "Escalated: High Value (>50k AED) & FWA Flag to Medical Director & Legal Counsel",
      "status": "ESCALATED",
      "createdBy": "agent",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-24T15:40:00.000Z",
      "updatedAt": "2026-02-25T10:00:00.000Z"
    }
  ],
  "DenialCaseHistory": [
    {
      "id": "80000000-0000-0000-0000-000000000001",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000004",
      "eventType": "INGESTION",
      "fromStatus": null,
      "toStatus": "DRAFT",
      "actorId": null,
      "actorName": "Recon Handoff Listener",
      "actionTimestamp": "2026-01-20T08:00:00.000Z",
      "reason": "ERA Remittance variance 835 parsed with zero payment and code MNEC-002",
      "payload": {
        "varianceId": "v4444444-4444-4444-8444-444444444004",
        "amountAed": 4100
      },
      "previousHashHex": null,
      "eventHashHex": "a1b2c3d4e5f60102030405060708091011121314151617181920212223242526",
      "createdBy": "system",
      "updatedBy": "system",
      "createdAt": "2026-01-20T08:00:00.000Z",
      "updatedAt": "2026-01-20T08:00:00.000Z"
    },
    {
      "id": "80000000-0000-0000-0000-000000000002",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000004",
      "eventType": "DRAFT_GENERATED",
      "fromStatus": "DRAFT",
      "toStatus": "DRAFT",
      "actorId": null,
      "actorName": "Claude 3.7 Sonnet (Bedrock Gateway)",
      "actionTimestamp": "2026-01-20T08:30:00.000Z",
      "reason": "Synthesized medical necessity counter-argument from STOP-BANG questionnaire and DHA Guideline CPG-2025-08",
      "payload": {
        "model": "anthropic.claude-sonnet-4",
        "tokenized": true,
        "inputTokens": 380,
        "outputTokens": 240
      },
      "previousHashHex": "a1b2c3d4e5f60102030405060708091011121314151617181920212223242526",
      "eventHashHex": "b2c3d4e5f6a10203040506070809101112131415161718192021222324252627",
      "createdBy": "agent",
      "updatedBy": "agent",
      "createdAt": "2026-01-20T08:30:00.000Z",
      "updatedAt": "2026-01-20T08:30:00.000Z"
    },
    {
      "id": "80000000-0000-0000-0000-000000000003",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000004",
      "eventType": "STATUS_CHANGE",
      "fromStatus": "DRAFT",
      "toStatus": "SUBMITTED",
      "actorId": "33333333-3333-4333-8333-333333333333",
      "actorName": "Sara Al Marri, MD",
      "actionTimestamp": "2026-01-25T10:00:00.000Z",
      "reason": "Clinician reviewed rebuttal and signed off for DHPO resubmission",
      "payload": {
        "txnRef": "TXN-APL-20260125-004",
        "signOffRole": "reviewer"
      },
      "previousHashHex": "b2c3d4e5f6a10203040506070809101112131415161718192021222324252627",
      "eventHashHex": "c3d4e5f6a1b20304050607080910111213141516171819202122232425262728",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-01-25T10:00:00.000Z",
      "updatedAt": "2026-01-25T10:00:00.000Z"
    },
    {
      "id": "80000000-0000-0000-0000-000000000004",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000004",
      "eventType": "STATUS_CHANGE",
      "fromStatus": "SUBMITTED",
      "toStatus": "WON",
      "actorId": "33333333-3333-4333-8333-333333333333",
      "actorName": "Sara Al Marri, MD",
      "actionTimestamp": "2026-02-02T16:00:00.000Z",
      "reason": "Payer Daman accepted resubmission; remittance advice received with 4,100 AED credited",
      "payload": {
        "recoveredAed": 4100,
        "varianceClosed": true,
        "daysToResolution": 8
      },
      "previousHashHex": "c3d4e5f6a1b20304050607080910111213141516171819202122232425262728",
      "eventHashHex": "d4e5f6a1b2c30405060708091011121314151617181920212223242526272829",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-02T16:00:00.000Z",
      "updatedAt": "2026-02-02T16:00:00.000Z"
    },
    {
      "id": "80000000-0000-0000-0000-000000000005",
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "denialCaseId": "10000000-0000-0000-0000-000000000006",
      "eventType": "STATUS_CHANGE",
      "fromStatus": "DRAFT",
      "toStatus": "ESCALATED",
      "actorId": "33333333-3333-4333-8333-333333333333",
      "actorName": "Sara Al Marri, MD",
      "actionTimestamp": "2026-02-25T10:00:00.000Z",
      "reason": "FWA unbundling pattern verified across claims; mandatory HICAL report filed with DHIC under Law 11/2013",
      "payload": {
        "hicalRef": "HICAL-DHIC-20260301-001",
        "fwaFlag": true,
        "amountAed": 68500
      },
      "previousHashHex": null,
      "eventHashHex": "e5f6a1b2c3d40506070809101112131415161718192021222324252627282930",
      "createdBy": "Sara Al Marri, MD",
      "updatedBy": "Sara Al Marri, MD",
      "createdAt": "2026-02-25T10:00:00.000Z",
      "updatedAt": "2026-02-25T10:00:00.000Z"
    }
  ]
};

async function seedGroupJ() {
  console.log('🚀 [Group J Seed] Initializing Denial Appeal & Recovery Agent seed (Pure TS)...');
  const data = GROUP_J_SEED_DATA;

  // ──────────────────────────────────────────────
  // 0. Payers (prerequisite for DenialCase / Reconciliation)
  // ──────────────────────────────────────────────
  console.log('📦 Seeding Payers...');
  for (const p of (data as any).prerequisites?.payers || []) {
    await prisma.payer.upsert({
      where: { id: p.id },
      create: {
        id: p.id,
        payerCode: p.payerCode,
        name: p.name,
        license: p.license ?? null,
        type: p.type ?? null,
        active: p.active ?? true,
      },
      update: {
        name: p.name,
        active: p.active ?? true,
      },
    });
  }

  // ──────────────────────────────────────────────
  // 1. Denial Codes (prerequisite for DenialCase)
  // ──────────────────────────────────────────────
  console.log('📦 Seeding DenialCodes...');
  for (const dc of (data as any).prerequisites?.denialCodes || []) {
    await prisma.denialCode.upsert({
      where: { code: dc.code },
      create: {
        code: dc.code,
        description: dc.description,
        family: dc.family,
        evidenceCategory: dc.evidenceCategory ?? null,
        fwaFlag: dc.fwaFlag ?? false,
        effectiveFrom: dc.effectiveFrom ? new Date(dc.effectiveFrom) : undefined,
        effectiveTo: dc.effectiveTo ? new Date(dc.effectiveTo) : null,
        payerSpecificNote: dc.payerSpecificNote ?? null,
      },
      update: {
        description: dc.description,
        family: dc.family,
        evidenceCategory: dc.evidenceCategory ?? null,
        fwaFlag: dc.fwaFlag ?? false,
        effectiveFrom: dc.effectiveFrom ? new Date(dc.effectiveFrom) : undefined,
        payerSpecificNote: dc.payerSpecificNote ?? null,
      },
    });
  }

  // ──────────────────────────────────────────────
  // 2. DenialCase
  // ──────────────────────────────────────────────
  console.log('📦 Seeding DenialCases...');
  for (const dc of (data as any).DenialCase || []) {
    await prisma.denialCase.upsert({
      where: { id: dc.id },
      create: {
        id: dc.id,
        tenantId: dc.tenantId,
        caseId: null,  // FK to case table — omit to avoid FK violation; cases are managed by preauth seed
        claimId: dc.claimId ?? null,
        payerId: dc.payerId,
        denialCodeId: dc.denialCodeId,
        rootCause: dc.rootCause ?? null,
        amountAed: dc.amountAed,
        deadlineAt: dc.deadlineAt ? new Date(dc.deadlineAt) : null,
        winnability: dc.winnability ?? null,
        status: dc.status,
        appealDraft: dc.appealDraft ?? null,
        urgencyScore: dc.urgencyScore ?? null,
        winnabilityScore: dc.winnabilityScore ?? null,
        priorityRank: dc.priorityRank ?? null,
        valueAtStake: dc.valueAtStake ?? null,
        transactionReference: dc.transactionReference ?? null,
        outcomeStatus: dc.outcomeStatus ?? null,
        outcomeAmount: dc.outcomeAmount ?? null,
        timeToResolution: dc.timeToResolution ?? null,
        impactRoi: dc.impactRoi ?? null,
        fwaFlag: dc.fwaFlag ?? false,
        hicalFiledAt: dc.hicalFiledAt ? new Date(dc.hicalFiledAt) : null,
        hicalReference: dc.hicalReference ?? null,
        submittedAt: dc.submittedAt ? new Date(dc.submittedAt) : null,
        decidedAt: dc.decidedAt ? new Date(dc.decidedAt) : null,
        createdBy: dc.createdBy ?? null,
        updatedBy: dc.updatedBy ?? null,
        createdAt: dc.createdAt ? new Date(dc.createdAt) : undefined,
        updatedAt: dc.updatedAt ? new Date(dc.updatedAt) : undefined,
      },
      update: {
        status: dc.status,
        updatedAt: dc.updatedAt ? new Date(dc.updatedAt) : undefined,
        outcomeStatus: dc.outcomeStatus ?? null,
        transactionReference: dc.transactionReference ?? null,
      },
    });
  }

  // ──────────────────────────────────────────────
  // 3. Appeal
  // ──────────────────────────────────────────────
  console.log('📦 Seeding Appeals...');
  for (const a of (data as any).Appeal || []) {
    await prisma.appeal.upsert({
      where: { id: a.id },
      create: {
        id: a.id,
        tenantId: a.tenantId,
        denialCaseId: a.denialCaseId,
        status: a.status,
        draftedBy: a.draftedBy ?? null,
        evidence: a.evidence ?? undefined,
        regulatoryCitation: a.regulatoryCitation ?? null,
        urgencyScore: a.urgencyScore ?? null,
        valueScore: a.valueScore ?? null,
        winnabilityScore: a.winnabilityScore ?? null,
        priorityScore: a.priorityScore ?? null,
        appealDraft: a.appealDraft ?? null,
        transactionReference: a.transactionReference ?? null,
        submittedAt: a.submittedAt ? new Date(a.submittedAt) : null,
        outcomeAt: a.outcomeAt ? new Date(a.outcomeAt) : null,
        outcomeStatus: a.outcomeStatus ?? null,
        recoveredAed: a.recoveredAed ?? null,
        timeToResolution: a.timeToResolution ?? null,
        impactRoi: a.impactRoi ?? null,
        eclaimPayloadId: a.eclaimPayloadId ?? null,
        createdBy: a.createdBy ?? null,
        updatedBy: a.updatedBy ?? null,
        createdAt: a.createdAt ? new Date(a.createdAt) : undefined,
        updatedAt: a.updatedAt ? new Date(a.updatedAt) : undefined,
      },
      update: {
        status: a.status,
        updatedAt: a.updatedAt ? new Date(a.updatedAt) : undefined,
        outcomeStatus: a.outcomeStatus ?? null,
        transactionReference: a.transactionReference ?? null,
      },
    });
  }
  // ──────────────────────────────────────────────
  // 3.5 Reconciliation & Variance (routed underpayment)
  // ──────────────────────────────────────────────
  console.log('📦 Seeding Reconciliation & Variance (routed underpayment)...');
  await prisma.reconciliation.upsert({
    where: { id: '81111111-1111-4111-8111-111111111111' },
    create: {
      id: '81111111-1111-4111-8111-111111111111',
      tenantId: '11111111-1111-4111-8111-111111111111',
      caseId: '10000000-0000-0000-0000-000000000001',
      claimId: 'CLM-80019283',
      payerId: 'd1111111-1111-4111-8111-111111111111',
      billedAed: 10000,
      paidAed: 5500,
      varianceAed: 4500,
      status: 'UNDERPAID',
      investigationStatus: 'NEW',
    },
    update: { status: 'UNDERPAID' },
  });

  await prisma.variance.upsert({
    where: { id: '91111111-1111-4111-8111-111111111111' },
    create: {
      id: '91111111-1111-4111-8111-111111111111',
      tenantId: '11111111-1111-4111-8111-111111111111',
      reconciliationId: '81111111-1111-4111-8111-111111111111',
      denialCodeId: 'PRCE-009',
      reasonCode: 'GENUINE_UNDERPAYMENT',
      amountAed: 4500,
      routedToAppeal: true,
      appealId: '20000000-0000-0000-0000-000000000008',
      dueAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      status: 'ROUTED_TO_APPEAL',
    },
    update: { routedToAppeal: true, appealId: '20000000-0000-0000-0000-000000000008' },
  });

  // ──────────────────────────────────────────────
  // 4. ComplaintCase
  // ──────────────────────────────────────────────
  console.log('📦 Seeding ComplaintCases...');
  for (const cc of (data as any).ComplaintCase || []) {
    await prisma.complaintCase.upsert({
      where: { id: cc.id },
      create: {
        id: cc.id,
        tenantId: cc.tenantId,
        caseId: null,  // nullable FK — avoid FK violation
        category: cc.category,
        detail: cc.detail ?? null,
        status: cc.status,
        intakeSource: cc.intakeSource ?? null,
        deadlineAt: cc.deadlineAt ? new Date(cc.deadlineAt) : null,
        createdBy: cc.createdBy ?? null,
        updatedBy: cc.updatedBy ?? null,
        createdAt: cc.createdAt ? new Date(cc.createdAt) : undefined,
        updatedAt: cc.updatedAt ? new Date(cc.updatedAt) : undefined,
      },
      update: {
        status: cc.status,
        updatedAt: cc.updatedAt ? new Date(cc.updatedAt) : undefined,
      },
    });
  }

  // ──────────────────────────────────────────────
  // 5. RecoveryCase
  // ──────────────────────────────────────────────
  console.log('📦 Seeding RecoveryCases...');
  for (const rc of (data as any).RecoveryCase || []) {
    await prisma.recoveryCase.upsert({
      where: { id: rc.id },
      create: {
        id: rc.id,
        tenantId: rc.tenantId,
        caseId: null,  // nullable FK — avoid FK violation
        reason: rc.reason,
        subrogationTarget: rc.subrogationTarget ?? null,
        status: rc.status,
        amountAed: rc.amountAed ?? null,
        fwaFlag: rc.fwaFlag ?? false,
        hicalRequired: rc.hicalRequired ?? false,
        createdBy: rc.createdBy ?? null,
        updatedBy: rc.updatedBy ?? null,
        createdAt: rc.createdAt ? new Date(rc.createdAt) : undefined,
        updatedAt: rc.updatedAt ? new Date(rc.updatedAt) : undefined,
      },
      update: {
        status: rc.status,
        updatedAt: rc.updatedAt ? new Date(rc.updatedAt) : undefined,
      },
    });
  }

  // ──────────────────────────────────────────────
  // 6. HicalReport
  // ──────────────────────────────────────────────
  console.log('📦 Seeding HicalReports...');
  for (const hr of (data as any).HicalReport || []) {
    await prisma.hicalReport.upsert({
      where: { id: hr.id },
      create: {
        id: hr.id,
        tenantId: hr.tenantId,
        denialCaseId: hr.denialCaseId ?? null,
        recoveryCaseId: hr.recoveryCaseId ?? null,
        reportRef: hr.reportRef,
        submittedTo: hr.submittedTo ?? null,
        lawReference: hr.lawReference ?? null,
        filedAt: hr.filedAt ? new Date(hr.filedAt) : null,
        status: hr.status,
        createdBy: hr.createdBy ?? null,
        updatedBy: hr.updatedBy ?? null,
        createdAt: hr.createdAt ? new Date(hr.createdAt) : undefined,
        updatedAt: hr.updatedAt ? new Date(hr.updatedAt) : undefined,
      },
      update: {
        status: hr.status,
        updatedAt: hr.updatedAt ? new Date(hr.updatedAt) : undefined,
      },
    });
  }

  // ──────────────────────────────────────────────
  // 7. EvidenceItem
  // ──────────────────────────────────────────────
  console.log('📦 Seeding EvidenceItems...');
  for (const ei of (data as any).EvidenceItem || []) {
    await prisma.evidenceItem.upsert({
      where: { id: ei.id },
      create: {
        id: ei.id,
        tenantId: ei.tenantId,
        denialCaseId: ei.denialCaseId ?? null,
        evidenceType: ei.evidenceType,
        sourceType: ei.sourceType ?? null,
        sourceId: ei.sourceId ?? null,
        citation: ei.citation ?? null,
        relevanceScore: ei.relevanceScore ?? null,
        extractedAt: ei.extractedAt ? new Date(ei.extractedAt) : null,
        createdBy: ei.createdBy ?? null,
        updatedBy: ei.updatedBy ?? null,
        createdAt: ei.createdAt ? new Date(ei.createdAt) : undefined,
        updatedAt: ei.updatedAt ? new Date(ei.updatedAt) : undefined,
      },
      update: {
        evidenceType: ei.evidenceType,
        updatedAt: ei.updatedAt ? new Date(ei.updatedAt) : undefined,
      },
    });
  }

  // ──────────────────────────────────────────────
  // 8. AppealAssignment
  // ──────────────────────────────────────────────
  console.log('📦 Seeding AppealAssignments...');
  for (const aa of (data as any).AppealAssignment || []) {
    await prisma.appealAssignment.upsert({
      where: { id: aa.id },
      create: {
        id: aa.id,
        tenantId: aa.tenantId,
        denialCaseId: aa.denialCaseId ?? null,
        assignedReviewerId: aa.assignedReviewerId,
        assignmentDate: aa.assignmentDate ? new Date(aa.assignmentDate) : new Date(),
        assignmentReason: aa.assignmentReason ?? null,
        status: aa.status,
        createdBy: aa.createdBy ?? null,
        updatedBy: aa.updatedBy ?? null,
        createdAt: aa.createdAt ? new Date(aa.createdAt) : undefined,
        updatedAt: aa.updatedAt ? new Date(aa.updatedAt) : undefined,
      },
      update: {
        status: aa.status,
        updatedAt: aa.updatedAt ? new Date(aa.updatedAt) : undefined,
      },
    });
  }

  // ──────────────────────────────────────────────
  // 9. DenialCaseHistory
  // ──────────────────────────────────────────────
  console.log('📦 Seeding DenialCaseHistories...');
  for (const dch of (data as any).DenialCaseHistory || []) {
    const prevHex: string | null = dch.previousHashHex ?? null;
    const evtHex: string = dch.eventHashHex;
    await prisma.denialCaseHistory.upsert({
      where: { id: dch.id },
      create: {
        id: dch.id,
        tenantId: dch.tenantId,
        denialCaseId: dch.denialCaseId,
        eventType: dch.eventType,
        fromStatus: dch.fromStatus ?? null,
        toStatus: dch.toStatus ?? null,
        actorId: dch.actorId ?? null,
        actorName: dch.actorName ?? null,
        reason: dch.reason ?? null,
        payload: dch.payload ?? undefined,
        previousHash: prevHex ? Buffer.from(prevHex.padEnd(64, '0'), 'hex') : null,
        eventHash: Buffer.from(evtHex.padEnd(64, '0'), 'hex'),
        actionTimestamp: dch.actionTimestamp ? new Date(dch.actionTimestamp) : new Date(dch.createdAt ?? Date.now()),
        createdBy: dch.createdBy ?? null,
        updatedBy: dch.updatedBy ?? null,
        createdAt: dch.createdAt ? new Date(dch.createdAt) : undefined,
        updatedAt: dch.updatedAt ? new Date(dch.updatedAt) : undefined,
      },
      update: {
        updatedAt: dch.updatedAt ? new Date(dch.updatedAt) : undefined,
      },
    });
  }

  console.log('✅ [Group J Seed] All 8 Group J models seeded successfully!');
}

seedGroupJ()
  .catch((e) => {
    console.error('❌ Error during Group J seed execution:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
