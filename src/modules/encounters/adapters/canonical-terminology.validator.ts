import { Injectable } from '@nestjs/common';
import {
  TerminologyMappingService,
  type TerminologyType,
} from '../../../fhir/services/terminology-mapping.service';
import { terminologyUnmapped } from '../common/api-error';
import { TerminologyValidator } from '../ports/terminology.validator';

@Injectable()
export class CanonicalTerminologyValidator extends TerminologyValidator {
  constructor(private readonly terminology: TerminologyMappingService) {
    super();
  }

  async assertDiagnosisCode(code: string, field = 'code'): Promise<void> {
    await this.assertMapped('ICD10CM', code, field);
  }

  async assertActivityCode(code: string, codeSystem: string, field = 'code'): Promise<void> {
    const type: TerminologyType = codeSystem === 'DDC' ? 'DDC' : 'CPT';
    await this.assertMapped(type, code, field);
  }

  async assertFacility(code: string, tenantId: string, field = 'facilityId'): Promise<void> {
    await this.assertMapped('FACILITY', code, field, tenantId);
  }

  async assertClinician(code: string, tenantId: string, field = 'clinician'): Promise<void> {
    await this.assertMapped('CLINICIAN', code, field, tenantId);
  }

  private async assertMapped(
    type: TerminologyType,
    code: string,
    field: string,
    tenantId?: string,
  ): Promise<void> {
    const result = await this.terminology.resolve(type, code, { tenantId });
    if (!result.mapped) throw terminologyUnmapped(type, code, field);
  }
}
