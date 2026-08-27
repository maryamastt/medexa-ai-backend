import { Injectable } from '@nestjs/common';
import { FhirR4ValidationService, type InboundResource } from '../../../fhir/services/fhir-r4-validation.service';
import * as codesys from '../../../fhir/constants/code-systems';
import * as idsys from '../../../fhir/constants/identifier-systems';
import {
  FhirStructuralValidator,
  type FhirIngestionContext,
} from '../ports/fhir-structural.validator';

const ENCOUNTER_CLASS: Record<string, string> = {
  OUTPATIENT: 'AMB',
  INPATIENT: 'IMP',
  EMERGENCY: 'EMER',
  DAY_CASE: 'SS',
};

@Injectable()
export class FhirR4StructuralValidator extends FhirStructuralValidator {
  constructor(private readonly validator: FhirR4ValidationService) {
    super();
  }

  async validateEncounterCreate(
    payload: Record<string, unknown>,
    context?: FhirIngestionContext,
  ): Promise<void> {
    if (!context) return;
    const patientId = payload.patientId as string | undefined;
    const encounter = this.encounterResource(payload);
    const diagnoses = Array.isArray(payload.diagnoses) ? payload.diagnoses : [];
    const serviceLines = Array.isArray(payload.serviceLines) ? payload.serviceLines : [];
    const resources: InboundResource[] = [
      { resourceType: 'Encounter', resource: encounter },
      ...diagnoses.map((entry, index) => ({
        resourceType: 'Condition',
        resource: this.conditionResource(entry as Record<string, unknown>, patientId),
        pathPrefix: `diagnoses[${index}]`,
      })),
      ...serviceLines.map((entry, index) => ({
        resourceType: 'Procedure',
        resource: this.procedureResource(entry as Record<string, unknown>, patientId),
        pathPrefix: `serviceLines[${index}]`,
      })),
    ];
    await this.validator.validateInboundOrThrow(resources, {
      ...context,
      rawPayload: payload,
      quarantineResourceType: 'Encounter',
    });
  }

  async validateDiagnoses(
    payload: Record<string, unknown>[],
    context?: FhirIngestionContext,
  ): Promise<void> {
    if (!context || payload.length === 0) return;
    await this.validator.validateInboundOrThrow(
      payload.map((entry, index) => ({
        resourceType: 'Condition',
        resource: this.conditionResource(entry),
        pathPrefix: `diagnoses[${index}]`,
      })),
      { ...context, rawPayload: payload, quarantineResourceType: 'Condition' },
    );
  }

  async validateServiceLines(
    payload: Record<string, unknown>[],
    context?: FhirIngestionContext,
  ): Promise<void> {
    if (!context || payload.length === 0) return;
    await this.validator.validateInboundOrThrow(
      payload.map((entry, index) => ({
        resourceType: 'Procedure',
        resource: this.procedureResource(entry),
        pathPrefix: `serviceLines[${index}]`,
      })),
      { ...context, rawPayload: payload, quarantineResourceType: 'Procedure' },
    );
  }

  private encounterResource(payload: Record<string, unknown>): Record<string, unknown> {
    const period = payload.period;
    return {
      resourceType: 'Encounter',
      status: 'in-progress',
      class: {
        system: codesys.ENCOUNTER_CLASS,
        code: ENCOUNTER_CLASS[String(payload.class)] ?? payload.class,
      },
      subject: payload.patientId
        ? { reference: `Patient/${payload.patientId}`, identifier: { system: idsys.PATIENT_ID, value: payload.patientId } }
        : undefined,
      period,
      participant: payload.clinician
        ? [{ individual: { identifier: { system: idsys.CLINICIAN_ID, value: payload.clinician } } }]
        : [],
      serviceProvider: payload.facilityId
        ? { identifier: { system: idsys.FACILITY_ID, value: payload.facilityId } }
        : undefined,
    };
  }

  private conditionResource(
    payload: Record<string, unknown>,
    patientId = 'inbound',
  ): Record<string, unknown> {
    return {
      resourceType: 'Condition',
      category: [{ coding: [{ system: codesys.CONDITION_CATEGORY, code: 'encounter-diagnosis' }] }],
      code: { coding: [{ system: codesys.ICD10_CM, code: payload.code }] },
      subject: { reference: `Patient/${patientId}`, identifier: { system: idsys.PATIENT_ID, value: patientId } },
    };
  }

  private procedureResource(
    payload: Record<string, unknown>,
    patientId = 'inbound',
  ): Record<string, unknown> {
    const codeSystem = payload.codeSystem === 'DDC' ? `${codesys.MEDEXA_NAMESPACE}/CodeSystem/ddc` : codesys.CPT;
    return {
      resourceType: 'Procedure',
      status: 'completed',
      code: { coding: [{ system: codeSystem, code: payload.code }] },
      subject: { reference: `Patient/${patientId}`, identifier: { system: idsys.PATIENT_ID, value: patientId } },
      encounter: { reference: 'Encounter/inbound', identifier: { system: idsys.ENCOUNTER_ID, value: 'inbound' } },
      performer: payload.clinicianLicenceId
        ? [{ actor: { identifier: { system: idsys.CLINICIAN_ID, value: payload.clinicianLicenceId } } }]
        : [],
    };
  }
}
