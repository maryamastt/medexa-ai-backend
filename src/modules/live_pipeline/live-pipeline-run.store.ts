import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { LivePipelineRun } from './live-pipeline.types';

/** ponytail: single-instance in-memory store — not safe behind load balancers. */
export class LivePipelineRunStore {
  private readonly runs = new Map<string, LivePipelineRun>();

  create(partial: Pick<LivePipelineRun, 'tenantId' | 'profileKey' | 'scenario' | 'status'>): LivePipelineRun {
    const now = new Date().toISOString();
    const run: LivePipelineRun = {
      operationId: randomUUID(),
      tenantId: partial.tenantId,
      profileKey: partial.profileKey,
      scenario: partial.scenario,
      status: partial.status,
      steps: [],
      attempts: {},
      createdAt: now,
      updatedAt: now,
    };
    this.runs.set(run.operationId, run);
    return run;
  }

  get(operationId: string): LivePipelineRun {
    const run = this.runs.get(operationId);
    if (!run) {
      throw new NotFoundException({
        code: 'RUN_NOT_FOUND',
        message: 'Live pipeline run expired or not found (single-instance store)',
      });
    }
    return run;
  }

  save(run: LivePipelineRun): LivePipelineRun {
    run.updatedAt = new Date().toISOString();
    this.runs.set(run.operationId, run);
    return run;
  }
}
