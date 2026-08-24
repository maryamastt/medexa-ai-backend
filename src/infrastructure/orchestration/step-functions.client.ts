import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SFNClient,
  SendTaskSuccessCommand,
  StartExecutionCommand,
} from '@aws-sdk/client-sfn';
import { ClaimLifecycleStage } from '../../common/enums';

/**
 * AWS Step Functions — one state machine per claim lifecycle.
 * Stages: Claim Assembly → BRVR Scrub → Submission → Reconciliation → Appeals.
 */
@Injectable()
export class StepFunctionsClient {
  private readonly logger = new Logger(StepFunctionsClient.name);
  private client: SFNClient | null = null;

  constructor(private readonly config: ConfigService) {}

  private sdk(): SFNClient {
    if (!this.client) {
      this.client = new SFNClient({
        region: this.config.get<string>('aws.region') ?? 'me-central-1',
      });
    }
    return this.client;
  }

  async startClaimLifecycle(claimId: string, input: Record<string, unknown> = {}) {
    const arn = this.config.get<string>('stepFunctions.stateMachineArn');
    if (!arn) {
      this.logger.debug(
        `SFN stub start claim=${claimId} arn=unset payloadKeys=${Object.keys(input).join(',')}`,
      );
      return {
        executionArn: `stub:execution:${claimId}`,
        stage: ClaimLifecycleStage.ASSEMBLY,
        stub: true,
      };
    }
    try {
      const out = await this.sdk().send(
        new StartExecutionCommand({
          stateMachineArn: arn,
          name: `claim-${claimId}-${Date.now()}`.slice(0, 80),
          input: JSON.stringify({ claimId, ...input }),
        }),
      );
      return {
        executionArn: out.executionArn ?? `sfn:${claimId}`,
        stage: ClaimLifecycleStage.ASSEMBLY,
        stub: false,
      };
    } catch (err) {
      this.logger.warn(
        `SFN StartExecution failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        executionArn: `stub:execution:${claimId}`,
        stage: ClaimLifecycleStage.ASSEMBLY,
        stub: true,
        error: true,
      };
    }
  }

  async sendTaskSuccess(taskToken: string, output: Record<string, unknown>) {
    const arn = this.config.get<string>('stepFunctions.stateMachineArn');
    if (!arn) {
      this.logger.debug(`SFN stub taskSuccess token=${taskToken.slice(0, 8)}…`);
      return { stub: true, output };
    }
    try {
      await this.sdk().send(
        new SendTaskSuccessCommand({
          taskToken,
          output: JSON.stringify(output),
        }),
      );
      return { stub: false, output };
    } catch (err) {
      this.logger.warn(
        `SFN SendTaskSuccess failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { stub: true, error: true, output };
    }
  }
}
