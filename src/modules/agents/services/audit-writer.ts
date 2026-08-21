import { Injectable } from '@nestjs/common';

/** Append-only audit events for agent runs — wire to immutable audit store later. */
@Injectable()
export class AuditWriter {
  async write(_event: Record<string, unknown>) {
    return { stub: true };
  }
}
