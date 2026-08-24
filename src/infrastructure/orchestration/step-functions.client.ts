import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClaimLifecycleStage } from '../../common/enums';

/**
 * AWS Step Functions client stub — one state machine per claim lifecycle.
 * Stages: Claim Assembly → BRVR Scrub → Submission → Reconciliation → Appeals.
 */
@Injectable()
export class StepFunctionsClient {
  private readonly logger = new Logger(StepFunctionsClient.name);

  constructor(private readonly config: ConfigService) {}

  async startClaimLifecycle(claimId: string, input: Record<string, unknown> = {}) {
    const arn = this.config.get<string>('stepFunctions.stateMachineArn');
    this.logger.debug(
      `SFN stub start claim=${claimId} arn=${arn ?? 'unset'} payloadKeys=${Object.keys(input).join(',')}`,
    );
    return {
      executionArn: `stub:execution:${claimId}`,
      stage: ClaimLifecycleStage.ASSEMBLY,
      stub: true,
    };
  }

  async sendTaskSuccess(taskToken: string, output: Record<string, unknown>) {
    this.logger.debug(`SFN stub taskSuccess token=${taskToken.slice(0, 8)}…`);
    return { stub: true, output };
  }
}
