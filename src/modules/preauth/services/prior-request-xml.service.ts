import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ActivityCodeSystem,
  DiagnosisType,
  EncounterType,
} from '@prisma/client';
import { XMLParser } from 'fast-xml-parser';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  DHPO_DATETIME_PATTERN,
  DISPOSITION_FLAGS,
  EMIRATES_ID_PATTERN,
} from '../../claim-submission/constants/xml.constants';
import {
  fmtDhpoDateTime,
  fmtMoney,
} from '../../claim-submission/services/claim-submission-xml.service';
import {
  PREAUTH_ACTIVITY_TYPE_CODE,
  PREAUTH_DISPOSITION_FLAGS,
  PREAUTH_DRUG_ACTIVITY_TYPE,
  PREAUTH_ENCOUNTER_TYPE_CODE,
} from '../constants/preauth-xml.constants';

export type PriorRequestActivity = {
  id: string;
  start: Date;
  type: string;
  code: string;
  quantity: string;
  net: string;
  clinicianNotes: string;
};

export type PriorRequestContext = {
  priorRequestId: string;
  senderId: string;
  receiverId: string;
  facilityId: string;
  encounterType: string;
  patientId: string;
  emiratesId: string;
  clinicianLicenseId: string;
  diagnoses: Array<{ type: string; code: string }>;
  activities: PriorRequestActivity[];
  clinicianNotes: string;
  dispositionFlag: string;
  activityStart: Date;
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

/** ICD-10 for DHA eAuthorization — no decimal points (M54.5 → M545). */
export function formatIcdForPriorRequest(code: string): string {
  return code.replace(/\./g, '').toUpperCase();
}

export function diagnosisTypeForPriorRequest(
  type: DiagnosisType,
  ordinal: number,
): string {
  if (ordinal === 0 || type === DiagnosisType.Principal) return 'Principal';
  return 'Secondary';
}

export function activityTypeForPriorRequest(
  codeSystem: ActivityCodeSystem | string,
  code: string,
): string {
  if (/^\d{5}-\d{3}-\d{2}$/.test(code)) return PREAUTH_DRUG_ACTIVITY_TYPE;
  const sys = String(codeSystem) as ActivityCodeSystem;
  return PREAUTH_ACTIVITY_TYPE_CODE[sys] ?? '3';
}

export function priorRequestXml(
  ctx: PriorRequestContext,
  now: Date = new Date(),
): string {
  const header =
    '<Header>' +
    el('SenderID', ctx.senderId) +
    el('ReceiverID', ctx.receiverId) +
    el('TransactionDate', fmtDhpoDateTime(now)) +
    el('RecordCount', '1') +
    el('DispositionFlag', ctx.dispositionFlag) +
    '</Header>';

  let encounter =
    '<Encounter>' +
    el('FacilityID', ctx.facilityId) +
    el('Type', ctx.encounterType) +
    '<Patient>' +
    el('ID', ctx.patientId) +
    el('EmiratesID', ctx.emiratesId) +
    '</Patient>' +
    '<Clinician>' +
    el('LicenseID', ctx.clinicianLicenseId) +
    '</Clinician>';

  for (const dx of ctx.diagnoses) {
    encounter +=
      '<Diagnosis>' +
      el('Type', dx.type) +
      el('Code', formatIcdForPriorRequest(dx.code)) +
      '</Diagnosis>';
  }

  for (const activity of ctx.activities) {
    encounter +=
      '<Activity>' +
      el('ID', activity.id) +
      el('Start', fmtDhpoDateTime(activity.start)) +
      el('Type', activity.type) +
      el('Code', activity.code) +
      el('Quantity', activity.quantity) +
      el('Net', activity.net) +
      el('ClinicianNotes', activity.clinicianNotes) +
      '</Activity>';
  }

  encounter += '</Encounter>';

  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<PriorRequest xmlns:xsi="http://w3.org/2001/XMLSchema-instance" ' +
    'xsi:noNamespaceSchemaLocation="PriorRequest.xsd">' +
    header +
    encounter +
    '</PriorRequest>'
  );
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

function req(obj: Record<string, unknown> | undefined, path: string): unknown {
  if (!obj || obj[path] === undefined || obj[path] === '') {
    throw new Error(`Missing required element: ${path}`);
  }
  return obj[path];
}

/** Structural validation aligned with official PriorRequest.xsd shape. */
export function validatePriorRequestXml(xmlText: string): string[] {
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

  const root = asRecord(doc.PriorRequest);
  if (!root) return ['Missing root element PriorRequest'];

  try {
    const header = asRecord(req(root, 'Header') as Record<string, unknown>);
    for (const field of [
      'SenderID',
      'ReceiverID',
      'TransactionDate',
      'RecordCount',
      'DispositionFlag',
    ]) {
      req(header!, field);
    }
    const txDate = String(header!.TransactionDate);
    if (!DHPO_DATETIME_PATTERN.test(txDate)) {
      errors.push(`Invalid TransactionDate format: ${txDate}`);
    }
    const flag = String(header!.DispositionFlag);
    if (
      !PREAUTH_DISPOSITION_FLAGS.has(flag) &&
      !DISPOSITION_FLAGS.has(flag)
    ) {
      errors.push(`Invalid DispositionFlag: ${flag}`);
    }

    const encounter = asRecord(req(root, 'Encounter') as Record<string, unknown>);
    for (const field of ['FacilityID', 'Type']) req(encounter!, field);

    const patient = asRecord(req(encounter!, 'Patient') as Record<string, unknown>);
    req(patient!, 'ID');
    const emirates = String(patient!.EmiratesID ?? '');
    if (emirates && !EMIRATES_ID_PATTERN.test(emirates)) {
      errors.push(`Invalid EmiratesID: ${emirates}`);
    }

    const clinician = asRecord(
      req(encounter!, 'Clinician') as Record<string, unknown>,
    );
    req(clinician!, 'LicenseID');

    const diagnoses = asArray(encounter!.Diagnosis).flatMap((node) => {
      const dx = asRecord(node);
      return dx ? [dx] : [];
    });
    if (diagnoses.length === 0) {
      errors.push('Encounter must contain at least one Diagnosis');
    }

    const activities = asArray(encounter!.Activity).flatMap((node) => {
      const act = asRecord(node);
      return act ? [act] : [];
    });
    if (activities.length === 0) {
      errors.push('Encounter must contain at least one Activity');
    }
    for (const act of activities) {
      for (const field of [
        'ID',
        'Start',
        'Type',
        'Code',
        'Quantity',
        'Net',
        'ClinicianNotes',
      ]) {
        req(act, field);
      }
    }
  } catch (err) {
    errors.push((err as Error).message);
  }

  return errors;
}

export function renderPriorRequestXml(
  ctx: PriorRequestContext,
  now?: Date,
): string {
  const xmlText = priorRequestXml(ctx, now);
  const errors = validatePriorRequestXml(xmlText);
  if (errors.length) {
    throw new Error(
      `Generated PriorRequest XML failed validation: ${errors.join(' | ')}`,
    );
  }
  return xmlText;
}

@Injectable()
export class PriorRequestXmlService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async buildFromOrder(input: {
    tenantId: string;
    serviceOrderId: string;
    dispositionFlag?: string;
  }): Promise<{ xml: string; priorRequestId: string; validation: { valid: boolean; errors: string[] } }> {
    if (!this.prisma?.enabled) {
      throw new BadRequestException('Database is not configured');
    }

    const order = await this.prisma.db.serviceOrder.findFirst({
      where: {
        id: input.serviceOrderId,
        tenantId: input.tenantId,
        deletedAt: null,
      },
      include: {
        authorizationRequest: true,
        visit: {
          include: {
            coverage: { include: { payer: true, tpa: true } },
            cases: {
              where: { deletedAt: null },
              take: 1,
              orderBy: { createdAt: 'desc' },
              include: {
                payer: true,
                patient: true,
                diagnoses: { where: { deletedAt: null }, orderBy: { ordinal: 'asc' } },
                serviceLines: {
                  where: { deletedAt: null },
                  orderBy: { createdAt: 'asc' },
                },
              },
            },
          },
        },
        encounter: true,
      },
    });
    if (!order) throw new NotFoundException('ServiceOrder not found');

    const tenant = await this.prisma.raw.tenant.findFirst({
      where: { id: input.tenantId, deletedAt: null },
    });
    if (!tenant?.facilityLicense) {
      throw new UnprocessableEntityException('Tenant facilityLicense required for PriorRequest');
    }

    const caseRow = order.visit.cases[0];
    if (!caseRow?.patient) {
      throw new UnprocessableEntityException('Case with patient required for PriorRequest');
    }

    const encounter = order.encounter;
    if (!encounter) {
      throw new UnprocessableEntityException('Encounter required for PriorRequest');
    }

    const payer = caseRow.payer ?? order.visit.coverage?.payer;
    const tpa = order.visit.coverage?.tpa;
    const receiverId = tpa?.tpaCode ?? payer?.payerCode ?? 'TPA-001';

    const authReq = Array.isArray(order.authorizationRequest)
      ? order.authorizationRequest[0]
      : order.authorizationRequest;
    const priorRequestId = authReq
      ? `REQ-${authReq.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`
      : `REQ-${order.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

    const narrative =
      authReq?.necessityNarrative?.trim() ||
      order.description ||
      'Clinical justification per treating physician.';

    const matchedLines = caseRow.serviceLines.filter((l) => l.code === order.code);
    const lineSource =
      matchedLines.length > 0
        ? matchedLines
        : [
            {
              id: order.id,
              activityId: '1',
              code: order.code,
              codeSystem: ActivityCodeSystem.CPT,
              quantity: { toString: () => '1' },
              netAed: { toString: () => '0' },
            },
          ];

    const activities: PriorRequestActivity[] = lineSource.map((line, idx) => ({
      id: String(line.activityId ?? idx + 1),
      start: order.orderedAt ?? encounter.startAt ?? new Date(),
      type: activityTypeForPriorRequest(
        String(line.codeSystem ?? ActivityCodeSystem.CPT),
        line.code,
      ),
      code: line.code,
      quantity: Number(line.quantity?.toString?.() ?? line.quantity ?? 1).toFixed(2),
      net: fmtMoney(Number(line.netAed?.toString?.() ?? line.netAed ?? 0)),
      clinicianNotes: narrative,
    }));

    const diagnoses =
      caseRow.diagnoses.length > 0
        ? caseRow.diagnoses.map((d, i) => ({
            type: diagnosisTypeForPriorRequest(d.type as DiagnosisType, i),
            code: d.code,
          }))
        : [{ type: 'Principal', code: 'R69' }];

    const ctx: PriorRequestContext = {
      priorRequestId,
      senderId: tenant.facilityLicense,
      receiverId,
      facilityId: tenant.facilityLicense,
      encounterType:
        PREAUTH_ENCOUNTER_TYPE_CODE[
          encounter.encounterType as EncounterType
        ] ?? '2',
      patientId: caseRow.patient.mrn || caseRow.patient.id,
      emiratesId: caseRow.patient.emiratesId ?? '',
      clinicianLicenseId: encounter.clinicianId ?? 'DHA-P-0000000',
      diagnoses,
      activities,
      clinicianNotes: narrative,
      dispositionFlag: input.dispositionFlag ?? 'PRODUCTION',
      activityStart: order.orderedAt ?? encounter.startAt ?? new Date(),
    };

    const xml = renderPriorRequestXml(ctx);
    const errors = validatePriorRequestXml(xml);
    return {
      xml,
      priorRequestId,
      validation: { valid: errors.length === 0, errors },
    };
  }
}
