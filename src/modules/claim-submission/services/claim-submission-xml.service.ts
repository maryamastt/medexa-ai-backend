import { Injectable } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';
import {
  ActivityCodeSystem,
  DiagnosisType,
  EncounterType,
  ResubmissionType,
  type ActivityObservation,
  type ClaimSubmission,
  type Encounter,
  type Patient,
  type Payer,
  type Resubmission,
  type ServiceLine,
  type Tenant,
  type Tpa,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/client';
import {
  ACTIVITY_TYPE_CODE,
  DEFAULT_ENCOUNTER_END_TYPE,
  DEFAULT_ENCOUNTER_START_TYPE,
  DHPO_DATETIME_PATTERN,
  DISPOSITION_FLAGS,
  EMIRATES_ID_PATTERN,
  ENCOUNTER_TYPE_CODE,
} from '../constants/xml.constants';

import type { CaseAssemblyContext } from './assembly-gates';

export type XmlServiceLine = Pick<
  ServiceLine,
  | 'id'
  | 'activityId'
  | 'code'
  | 'codeSystem'
  | 'quantity'
  | 'netAed'
  | 'clinicianId'
  | 'priorAuthorizationId'
  | 'encounterId'
  | 'caseId'
  | 'description'
  | 'authRequired'
  | 'docReady'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt'
  | 'createdBy'
  | 'updatedBy'
> & {
  observations: Array<
    Pick<
      ActivityObservation,
      | 'id'
      | 'tenantId'
      | 'serviceLineId'
      | 'obsType'
      | 'code'
      | 'value'
      | 'valueType'
      | 'fileS3Key'
      | 'createdAt'
      | 'updatedAt'
      | 'deletedAt'
    >
  >;
};

export type XmlCaseContext = CaseAssemblyContext & {
  tenant: Pick<
    Tenant,
    | 'id'
    | 'name'
    | 'facilityLicense'
    | 'createdAt'
    | 'updatedAt'
    | 'deletedAt'
  >;
  patient: Pick<
    Patient,
    | 'id'
    | 'tenantId'
    | 'mrn'
    | 'emiratesId'
    | 'fullName'
    | 'createdAt'
    | 'updatedAt'
    | 'deletedAt'
  > | null;
  encounter: Pick<
    Encounter,
    | 'id'
    | 'tenantId'
    | 'patientId'
    | 'visitId'
    | 'coverageId'
    | 'caseId'
    | 'facilityId'
    | 'clinicianId'
    | 'encounterType'
    | 'startAt'
    | 'endAt'
    | 'attestedAt'
    | 'version'
    | 'createdAt'
    | 'updatedAt'
    | 'deletedAt'
    | 'createdBy'
    | 'updatedBy'
  > | null;
  serviceLines: XmlServiceLine[];
};

export type SubmissionXmlFields = {
  claimId: string;
  payer: Pick<
    Payer,
    | 'id'
    | 'payerCode'
    | 'name'
    | 'license'
    | 'active'
    | 'createdAt'
    | 'updatedAt'
    | 'deletedAt'
  >;
  tpa?: Pick<
    Tpa,
    | 'id'
    | 'tpaCode'
    | 'name'
    | 'active'
    | 'createdAt'
    | 'updatedAt'
    | 'deletedAt'
  > | null;
  grossAed: Decimal;
  patientShareAed: Decimal;
  netAed: Decimal;
  dispositionFlag: string;
};

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function el(tag: string, text: string | number | null | undefined): string {
  const value = text === null || text === undefined ? '' : String(text);
  return `<${tag}>${escapeXml(value)}</${tag}>`;
}

export function fmtDhpoDateTime(value: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dubai',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(value)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

export function fmtMoney(value: Decimal | number | string): string {
  return Number(value.toString()).toFixed(2);
}

function diagnosisTypeForXml(type: DiagnosisType): string {
  if (type === DiagnosisType.Admitting) return 'Secondary';
  return type;
}

export function receiverIdForCase(
  caseRow: XmlCaseContext,
  submission: SubmissionXmlFields,
): string {
  const tpa = submission.tpa ?? (caseRow.coverage?.tpa ? caseRow.coverage.tpa : null);
  return tpa?.tpaCode ?? submission.payer.payerCode;
}

export function claimSubmissionXml(
  caseRow: XmlCaseContext,
  submission: SubmissionXmlFields,
  resubmission?: Pick<Resubmission, 'resubmissionType' | 'comment' | 'attachmentS3Key'> | null,
  now: Date = new Date(),
): string {
  const tenant = caseRow.tenant;
  const patient = caseRow.patient;
  const coverage = caseRow.coverage;
  const encounter = caseRow.encounter;

  if (!encounter) {
    throw new Error(`Case ${caseRow.id} has no encounter — cannot render Claim.Submission XML.`);
  }
  if (!patient) {
    throw new Error(`Case ${caseRow.id} has no patient — cannot render Claim.Submission XML.`);
  }

  const emiratesId = patient.emiratesId ?? '';
  const memberId = coverage?.memberId ?? '';

  const header =
    '<Header>' +
    el('SenderID', tenant.facilityLicense ?? '') +
    el('ReceiverID', receiverIdForCase(caseRow, submission)) +
    el('TransactionDate', fmtDhpoDateTime(now)) +
    el('RecordCount', '1') +
    el('DispositionFlag', submission.dispositionFlag) +
    '</Header>';

  let claim =
    '<Claim>' +
    el('ID', submission.claimId) +
    el('MemberID', memberId) +
    el('PayerID', submission.payer.payerCode) +
    el('ProviderID', tenant.facilityLicense ?? '') +
    el('EmiratesIDNumber', emiratesId) +
    el('Gross', fmtMoney(submission.grossAed)) +
    el('PatientShare', fmtMoney(submission.patientShareAed)) +
    el('Net', fmtMoney(submission.netAed));

  claim +=
    '<Encounter>' +
    el('FacilityID', tenant.facilityLicense ?? '') +
    el('Type', ENCOUNTER_TYPE_CODE[encounter.encounterType as EncounterType] ?? '1') +
    el('PatientID', patient.mrn || patient.id) +
    el('Start', fmtDhpoDateTime(encounter.startAt)) +
    (encounter.endAt ? el('End', fmtDhpoDateTime(encounter.endAt)) : '') +
    el('StartType', DEFAULT_ENCOUNTER_START_TYPE) +
    el('EndType', DEFAULT_ENCOUNTER_END_TYPE) +
    '</Encounter>';

  for (const diagnosis of caseRow.diagnoses) {
    claim += '<Diagnosis>' + el('Type', diagnosisTypeForXml(diagnosis.type)) + el('Code', diagnosis.code) + '</Diagnosis>';
  }

  for (const line of caseRow.serviceLines) {
    let activity =
      '<Activity>' +
      el('ID', line.activityId || line.id) +
      el('Start', fmtDhpoDateTime(encounter.startAt)) +
      el('Type', ACTIVITY_TYPE_CODE[line.codeSystem as ActivityCodeSystem] ?? '3') +
      el('Code', line.code) +
      el('Quantity', line.quantity.toString()) +
      el('Net', fmtMoney(line.netAed)) +
      el('Clinician', line.clinicianId);
    if (line.priorAuthorizationId) {
      activity += el('PriorAuthorizationID', line.priorAuthorizationId);
    }
    for (const obs of line.observations) {
      activity +=
        '<Observation>' +
        el('Type', obs.obsType) +
        el('Code', obs.code) +
        (obs.value != null ? el('Value', obs.value) : '') +
        (obs.valueType ? el('ValueType', obs.valueType) : '') +
        '</Observation>';
    }
    activity += '</Activity>';
    claim += activity;
  }

  if (resubmission?.resubmissionType) {
    claim +=
      '<Resubmission>' +
      el('Type', resubmission.resubmissionType) +
      el('Comment', resubmission.comment ?? '') +
      (resubmission.attachmentS3Key ? el('Attachment', resubmission.attachmentS3Key) : '') +
      '</Resubmission>';
  }

  claim += '</Claim>';

  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Claim.Submission xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
    'xsi:noNamespaceSchemaLocation="ClaimSubmission_Medexa_Draft.xsd">' +
    header +
    claim +
    '</Claim.Submission>'
  );
}

function req(obj: Record<string, unknown> | undefined, path: string): unknown {
  if (!obj || obj[path] === undefined || obj[path] === '') {
    throw new Error(`Missing required element: ${path}`);
  }
  return obj[path];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

/** Draft-XSD structural validation (no native libxml on Windows). */
export function validateClaimSubmissionXml(xmlText: string): string[] {
  const errors: string[] = [];
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
  });

  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xmlText) as Record<string, unknown>;
  } catch (err) {
    return [`Malformed XML: ${(err as Error).message}`];
  }

  const root = asRecord(doc['Claim.Submission']);
  if (!root) {
    return ['Missing root element Claim.Submission'];
  }

  try {
    const header = asRecord(req(root, 'Header') as Record<string, unknown>);
    for (const field of ['SenderID', 'ReceiverID', 'TransactionDate', 'RecordCount', 'DispositionFlag']) {
      req(header!, field);
    }
    const txDate = String(header!.TransactionDate);
    if (!DHPO_DATETIME_PATTERN.test(txDate)) {
      errors.push(`Invalid TransactionDate format: ${txDate}`);
    }
    const flag = String(header!.DispositionFlag);
    if (!DISPOSITION_FLAGS.has(flag)) {
      errors.push(`Invalid DispositionFlag: ${flag}`);
    }

    const claims = asArray(asRecord(root.Claim)) as Record<string, unknown>[];
    if (claims.length === 0) {
      errors.push('Claim.Submission must contain at least one Claim element');
    }

    for (const claim of claims) {
      for (const field of ['ID', 'MemberID', 'PayerID', 'ProviderID', 'EmiratesIDNumber', 'Gross', 'PatientShare', 'Net']) {
        req(claim, field);
      }
      const emirates = String(claim.EmiratesIDNumber);
      if (!EMIRATES_ID_PATTERN.test(emirates)) {
        errors.push(`Invalid EmiratesIDNumber: ${emirates}`);
      }

      const encounter = asRecord(req(claim, 'Encounter') as Record<string, unknown>);
      for (const field of ['FacilityID', 'Type', 'PatientID', 'Start', 'StartType', 'EndType']) {
        req(encounter!, field);
      }
      if (!DHPO_DATETIME_PATTERN.test(String(encounter!.Start))) {
        errors.push(`Invalid Encounter.Start format: ${encounter!.Start}`);
      }

      const diagnoses = asArray(asRecord(claim.Diagnosis) as Record<string, unknown>);
      if (diagnoses.length === 0) {
        errors.push('Claim must contain at least one Diagnosis element');
      }

      const activities = asArray(asRecord(claim.Activity)) as Record<string, unknown>[];
      if (activities.length === 0) {
        errors.push('Claim must contain at least one Activity element');
      }
      for (const activity of activities) {
        for (const field of ['ID', 'Start', 'Type', 'Code', 'Quantity', 'Net', 'Clinician']) {
          req(activity, field);
        }
      }

      const resub = asRecord(claim.Resubmission);
      if (resub) {
        req(resub, 'Type');
        req(resub, 'Comment');
        const type = String(resub.Type);
        if (!Object.values(ResubmissionType).includes(type as ResubmissionType)) {
          errors.push(`Invalid Resubmission.Type: ${type}`);
        }
      }
    }
  } catch (err) {
    errors.push((err as Error).message);
  }

  return errors;
}

export function renderClaimSubmissionXml(
  caseRow: XmlCaseContext,
  submission: SubmissionXmlFields,
  resubmission?: Pick<Resubmission, 'resubmissionType' | 'comment' | 'attachmentS3Key'> | null,
  now?: Date,
): string {
  const xmlText = claimSubmissionXml(caseRow, submission, resubmission, now);
  const errors = validateClaimSubmissionXml(xmlText);
  if (errors.length) {
    throw new Error(
      `Generated Claim.Submission XML failed draft-XSD validation: ${errors.join(' | ')}`,
    );
  }
  return xmlText;
}

@Injectable()
export class ClaimSubmissionXmlService {
  receiverIdForCase = receiverIdForCase;
  claimSubmissionXml = claimSubmissionXml;
  validateClaimSubmissionXml = validateClaimSubmissionXml;
  renderClaimSubmissionXml = renderClaimSubmissionXml;
}

export function submissionFieldsFromCase(
  caseRow: XmlCaseContext,
  existing?: ClaimSubmission | null,
): SubmissionXmlFields {
  const net = caseRow.serviceLines.reduce(
    (sum, line) => sum + Number(line.netAed.toString()),
    0,
  );
  if (existing) {
    return {
      claimId: existing.claimId,
      payer: caseRow.payer,
      tpa: caseRow.coverage?.tpa ?? null,
      grossAed: existing.grossAed,
      patientShareAed: existing.patientShareAed,
      netAed: existing.netAed,
      dispositionFlag: existing.dispositionFlag,
    };
  }
  return {
    claimId: caseRow.caseRef,
    payer: caseRow.payer,
    tpa: caseRow.coverage?.tpa ?? null,
    grossAed: new Decimal(net),
    patientShareAed: new Decimal(0),
    netAed: new Decimal(net),
    dispositionFlag: 'PRODUCTION',
  };
}
