import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
  ConflictException,
} from '@nestjs/common';
import { Response } from 'express';
import {
  ReconNotFoundError,
  ReconInvalidStateTransitionError,
  ReconVersionConflictError,
  ReconValidationFailedError,
  ReconDuplicateResourceError,
} from '../errors/recon.errors';
import { DuplicateRemittanceError } from '../entities/reconciliation.types';

/**
 * Domain-scoped exception filter for ReconciliationController.
 * Maps reconciliation domain errors to the HTTP+error-code shape specified in recon-arch.txt.
 * Bound with @UseFilters(ReconciliationExceptionFilter) on the controller only \u2014
 * does NOT affect any global filter.
 */
@Catch()
export class ReconciliationExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ReconciliationExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();

    // Map domain errors \u2192 spec HTTP codes + error codes
    if (exception instanceof ReconNotFoundError) {
      res.status(404).json({ statusCode: 404, error: exception.code, message: exception.message });
      return;
    }
    if (exception instanceof ReconInvalidStateTransitionError) {
      res.status(422).json({ statusCode: 422, error: exception.code, message: exception.message });
      return;
    }
    if (exception instanceof ReconVersionConflictError) {
      res.status(409).json({ statusCode: 409, error: exception.code, message: exception.message });
      return;
    }
    if (exception instanceof ReconValidationFailedError) {
      res.status(422).json({ statusCode: 422, error: exception.code, message: exception.message });
      return;
    }
    if (
      exception instanceof ReconDuplicateResourceError ||
      exception instanceof DuplicateRemittanceError ||
      (exception as { code?: string })?.code === 'P2002'
    ) {
      res.status(409).json({
        statusCode: 409,
        error: 'DUPLICATE_RESOURCE',
        message: 'this transaction reference was already ingested',
      });
      return;
    }

    // NestJS HTTP exceptions pass through unchanged
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      res.status(status).json(body);
      return;
    }

    // Map NestJS built-ins thrown from lower layers
    if (exception instanceof NotFoundException) {
      res.status(404).json({ statusCode: 404, error: 'NOT_FOUND', message: (exception as Error).message });
      return;
    }
    if (exception instanceof UnprocessableEntityException) {
      res.status(422).json({ statusCode: 422, error: 'VALIDATION_FAILED', message: (exception as Error).message });
      return;
    }
    if (exception instanceof ConflictException) {
      res.status(409).json({ statusCode: 409, error: 'VERSION_CONFLICT', message: (exception as Error).message });
      return;
    }

    // Unknown errors \u2014 log and return 500
    this.logger.error('Unhandled reconciliation error', exception);
    res.status(500).json({ statusCode: 500, error: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' });
  }
}
