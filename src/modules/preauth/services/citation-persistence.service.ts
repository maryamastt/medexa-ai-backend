import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import type { LayerEvaluation } from './medical-necessity.service';

/**
 * Persist RuleLayerResult citations — explainability spine (WP-63–65).
 * Replaces previous results for the same request (idempotent re-assess).
 */
@Injectable()
export class CitationPersistenceService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async persistLayers(
    tenantId: string,
    authorizationRequestId: string,
    layers: LayerEvaluation[],
    actor: string,
  ): Promise<number> {
    if (!this.prisma?.enabled) return 0;

    await this.prisma.db.ruleLayerResult.deleteMany({
      where: { authorizationRequestId },
    });

    let written = 0;
    for (const layer of layers) {
      for (const match of layer.matches) {
        await this.prisma.db.ruleLayerResult.create({
          data: {
            tenantId,
            authorizationRequestId,
            layer: layer.layer,
            outcome: match.outcome,
            sourceRegister: match.source,
            ruleKey: match.code,
            reason: match.handling,
            createdBy: actor,
            updatedBy: actor,
          },
        });
        written += 1;
      }
    }
    return written;
  }
}
