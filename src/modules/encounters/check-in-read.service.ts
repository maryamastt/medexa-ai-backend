import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { hashPhi } from '../../infrastructure/database/phi-crypto';
import { EligibilityError } from '../eligibility/eligibility.error';
import { Coverage } from './entities/coverage.entity';
import { Facility } from './entities/facility.entity';
import { Patient } from './entities/patient.entity';

export interface CheckInPatientResponse {
  id: string;
  name: { text: string };
  birthDate: string | null;
  gender: string;
}

export interface CheckInFacilityResponse {
  id: string;
  name: string;
}

export interface CheckInCoverageResponse {
  rowId: string;
  payer: { code: string; name: string };
  member: { masked: string };
  status: string;
  planName: string | null;
  period: { start: string | null; end: string | null };
}

@Injectable()
export class CheckInReadService {
  constructor(
    @InjectRepository(Patient) private readonly patients: Repository<Patient>,
    @InjectRepository(Facility) private readonly facilities: Repository<Facility>,
    @InjectRepository(Coverage) private readonly coverages: Repository<Coverage>,
  ) {}

  async lookupPatientByEmiratesId(
    tenantId: string,
    emiratesId: string,
  ): Promise<CheckInPatientResponse> {
    const patient = await this.patients.findOne({
      where: { tenantId, emiratesIdHash: hashPhi(emiratesId.trim()) },
    });
    if (!patient) {
      throw new EligibilityError(
        'PATIENT_NOT_FOUND',
        'No patient was found for the supplied Emirates ID.',
        404,
      );
    }
    return {
      id: patient.id,
      name: { text: patient.fullName },
      birthDate: patient.dateOfBirth,
      gender: patient.gender ?? 'UNKNOWN',
    };
  }

  async listFacilities(
    tenantId: string,
    active?: boolean,
  ): Promise<CheckInFacilityResponse[]> {
    const facilities = await this.facilities.find({
      where: active === undefined ? { tenantId } : { tenantId, active },
      order: { name: 'ASC', code: 'ASC', id: 'ASC' },
    });
    return facilities.map((facility) => ({ id: facility.code, name: facility.name }));
  }

  async listCoverages(
    tenantId: string,
    patientId: string,
  ): Promise<{ data: CheckInCoverageResponse[] }> {
    const patient = await this.patients.findOne({ where: { tenantId, id: patientId } });
    if (!patient) {
      throw new EligibilityError('PATIENT_NOT_FOUND', 'The patient was not found.', 404);
    }
    const coverages = await this.coverages.find({
      where: { tenantId, patientId },
      relations: { payer: true },
      order: { effectiveFrom: 'DESC', createdAt: 'ASC', id: 'ASC' },
    });
    return {
      data: coverages.map((coverage) => ({
        rowId: coverage.id,
        payer: { code: coverage.payer.payerCode, name: coverage.payer.name },
        member: { masked: maskMemberId(coverage.memberId) },
        status: coverage.status,
        planName: coverage.planName,
        period: { start: coverage.effectiveFrom, end: coverage.effectiveTo },
      })),
    };
  }
}

function maskMemberId(value: string): string {
  const normalized = value.trim();
  if (!normalized) return '';
  if (normalized.length <= 4) return '*'.repeat(normalized.length);
  return `${'*'.repeat(normalized.length - 4)}${normalized.slice(-4)}`;
}
