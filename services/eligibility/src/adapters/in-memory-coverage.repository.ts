import type {
  CoverageRepository,
  CoverageRecord,
} from "../ports/coverage.repository.js";


export class InMemoryCoverageRepository
  implements CoverageRepository {

  private readonly records: CoverageRecord[] = [
    {
      memberId: "MEM-123",
      payerId: "DHA",
      active: true,
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
    },
  ];


  async findByPatientId(
    patientId: string,
  ): Promise<CoverageRecord | null> {

    if (!patientId) {
      return null;
    }

    return this.records[0] ?? null;
  }
}