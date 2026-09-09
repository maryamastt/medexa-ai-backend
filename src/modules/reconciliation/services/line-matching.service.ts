import { Injectable, Logger } from '@nestjs/common';
import { RemitLineEntity, ServiceLineReference } from '../entities/reconciliation.types';
import { SubmissionStatus } from '../enums';

export interface MatchLinesInput {
  remitLines: RemitLineEntity[];
  serviceLines: ServiceLineReference[];
  submissionStatus: SubmissionStatus;
}

export interface MatchLinesResult {
  matchedLines: RemitLineEntity[];
  matchedCount: number;
  unmatchedCount: number;
  preconditionPassed: boolean;
}

/**
 * WP-80 Line-by-Line Activity Matching:
 * Correlates each RemitLine to submitted ServiceLine on Activity.ID.
 */
@Injectable()
export class LineMatchingService {
  private readonly logger = new Logger(LineMatchingService.name);

  matchLines(input: MatchLinesInput): MatchLinesResult {
    // 1. Precondition Check: Submission must be Acknowledged
    if (input.submissionStatus !== SubmissionStatus.ACKNOWLEDGED) {
      this.logger.warn(
        `Precondition failed: ClaimSubmission status is '${input.submissionStatus}', expected 'ACKNOWLEDGED'. Lines remain unmatched.`,
      );
      const unlinked = input.remitLines.map((line) => ({
        ...line,
        serviceLineId: null,
        varianceAed: Math.round((line.netAed - line.paymentAmountAed) * 100) / 100,
      }));
      return {
        matchedLines: unlinked,
        matchedCount: 0,
        unmatchedCount: unlinked.length,
        preconditionPassed: false,
      };
    }

    // 2. Build ServiceLine lookup keyed by activityId
    const serviceLineMap = new Map<string, ServiceLineReference>();
    for (const sLine of input.serviceLines) {
      serviceLineMap.set(String(sLine.activityId).trim(), sLine);
    }

    // 3. Correlate RemitLine.activityId -> ServiceLine.id
    let matchedCount = 0;
    let unmatchedCount = 0;

    const matchedLines = input.remitLines.map((line) => {
      const varianceAed = Math.round((line.netAed - line.paymentAmountAed) * 100) / 100;
      if (line.serviceLineId) {
        matchedCount++;
        return {
          ...line,
          varianceAed,
        };
      }
      const match = serviceLineMap.get(String(line.activityId).trim());
      if (match) {
        matchedCount++;
        return {
          ...line,
          serviceLineId: match.id,
          varianceAed,
        };
      }
      unmatchedCount++;
      return {
        ...line,
        serviceLineId: null,
        varianceAed,
      };
    });

    return {
      matchedLines,
      matchedCount,
      unmatchedCount,
      preconditionPassed: true,
    };
  }
}
