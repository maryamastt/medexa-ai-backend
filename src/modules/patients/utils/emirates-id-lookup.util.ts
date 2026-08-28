import { hashPhi } from '../../../infrastructure/database/phi-crypto';
import { hashValue, normalizeEmiratesId } from './emirates-id.util';

/** Blind-hash candidates: TypeORM check-in rows may use hashPhi or Prisma/demo hashValue. */
export function emiratesIdLookupHashes(emiratesId: string): string[] {
  const normalized = normalizeEmiratesId(emiratesId);
  return [hashPhi(normalized), hashValue(normalized)];
}

export async function findPatientRowByEmiratesId<T extends { emiratesIdHash: string }>(
  repo: {
    findOne: (opts: {
      where: { tenantId: string; emiratesIdHash: string };
    }) => Promise<T | null>;
  },
  tenantId: string,
  emiratesId: string,
): Promise<T | null> {
  for (const emiratesIdHash of emiratesIdLookupHashes(emiratesId)) {
    const row = await repo.findOne({ where: { tenantId, emiratesIdHash } });
    if (row) return row;
  }
  return null;
}
