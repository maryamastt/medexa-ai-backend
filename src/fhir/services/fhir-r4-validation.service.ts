import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { validateResource } from '../validators/fhir-validator';
import type { FieldError, ValidationResult } from '../validators/errors';
import { QuarantineService } from './quarantine.service';

export type InboundResource = {
  resource: Record<string, unknown>;
  resourceType: string;
  pathPrefix?: string;
};

export type InboundValidationContext = {
  tenantId: string;
  source: string;
  actor?: string;
  correlationId?: string;
  quarantineResourceType?: string;
  rawPayload: unknown;
};

/** Reusable WP-26 gate: deterministic validation, quarantine, then typed rejection. */
@Injectable()
export class FhirR4ValidationService {
  constructor(private readonly quarantine: QuarantineService) {}

  validate(resource: Record<string, unknown>, resourceType: string): ValidationResult {
    return validateResource(resource, resourceType);
  }

  async validateInboundOrThrow(
    resources: InboundResource[],
    context: InboundValidationContext,
  ): Promise<ValidationResult[]> {
    const results = resources.map(({ resource, resourceType }) =>
      validateResource(resource, resourceType),
    );
    const issues = results.flatMap((result, index) => {
      const prefix = resources[index].pathPrefix;
      return result.errors.map((entry) => ({
        ...entry,
        path: prefix ? `${prefix}.${entry.path}` : entry.path,
      }));
    });
    if (!issues.length) return results;

    const correlationId = context.correlationId ?? randomUUID();
    await this.quarantine.record(
      {
        tenantId: context.tenantId,
        source: context.source,
        actor: context.actor,
        correlationId,
        resourceType:
          context.quarantineResourceType ?? resources[0]?.resourceType ?? 'Unknown',
        payload: context.rawPayload,
      },
      issues,
    );

    throw this.validationException(issues, correlationId);
  }

  private validationException(issues: FieldError[], correlationId: string): HttpException {
    return new HttpException(
      {
        error: {
          code: 'VALIDATION_FAILED',
          category: 'FHIR_STRUCTURE_INVALID',
          message: 'Inbound resource does not conform to the Medexa FHIR R4 profile.',
          correlationId,
          details: issues.map((entry) => ({
            field: entry.path,
            path: entry.path,
            issue: entry.code,
            message: entry.message,
          })),
        },
      },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}
