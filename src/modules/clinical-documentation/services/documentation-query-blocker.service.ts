import { Injectable } from '@nestjs/common';
import { QueryStatus } from '@prisma/client';

type QueryRow = { id: string; reason: string; status: QueryStatus };

/**
 * WP-175 — deterministic claim/documentation blocker.
 * Any non-CLOSED query blocks claim progression/submission.
 */
@Injectable()
export class DocumentationQueryBlockerService {
  isBlockingStatus(status: QueryStatus | string): boolean {
    return status !== QueryStatus.Closed;
  }

  blockingQueries<T extends QueryRow>(queries: T[]): T[] {
    return queries.filter((q) => this.isBlockingStatus(q.status));
  }

  assertNoOpenDocumentationQueries<T extends QueryRow>(queries: T[]): string[] {
    return this.blockingQueries(queries).map((q) => this.blockerMessage(q));
  }

  blockerMessage(query: QueryRow): string {
    if (query.status === QueryStatus.Open) {
      return `QUERY_OPEN: unresolved documentation query ${query.id} (${query.reason}) is still open.`;
    }
    if (query.status === QueryStatus.Answered) {
      return `QUERY_ANSWERED: documentation query ${query.id} (${query.reason}) awaits reviewer closure.`;
    }
    return `QUERY_BLOCKING: documentation query ${query.id} (${query.reason}) blocks claim progression.`;
  }
}
