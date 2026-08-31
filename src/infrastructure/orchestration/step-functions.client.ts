import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SFNClient,
  SendTaskFailureCommand,
  SendTaskSuccessCommand,
  StartExecutionCommand,
} from '@aws-sdk/client-sfn';
import { ClaimLifecycleStage, PreauthLifecycleStage } from '../../common/enums';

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

  /**
   * HLD §4.4 / SOW WP-69 — report a pre-auth activity failure back to
   * the state machine so the execution transitions to its error state.
   */
  async sendTaskFailure(taskToken: string, error: string, cause: string) {
    const arn = this.config.get<string>('stepFunctions.stateMachineArn');
    if (!arn) {
      this.logger.debug(`SFN stub taskFailure token=${taskToken.slice(0, 8)}… error=${error}`);
      return { stub: true };
    }
    try {
      await this.sdk().send(
        new SendTaskFailureCommand({ taskToken, error, cause }),
      );
      return { stub: false };
    } catch (err) {
      this.logger.warn(
        `SFN SendTaskFailure failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { stub: true, error: true };
    }
  }

  /**
   * HLD §5.4 / SOW WP-173 — kick off the pre-authorization pipeline state
   * machine for a specific service order.  The subject is the individual
   * service order (not the case, not the claim — HLD invariant #2).
   */
  async startPreauthLifecycle(serviceOrderId: string, input: Record<string, unknown> = {}) {
    const arn = this.config.get<string>('stepFunctions.preauthStateMachineArn');
    if (!arn) {
      this.logger.debug(
        `SFN stub start preauth order=${serviceOrderId} arn=unset payloadKeys=${Object.keys(input).join(',')}`,
      );
      return {
        executionArn: `stub:preauth:${serviceOrderId}`,
        stage: PreauthLifecycleStage.REQUIREMENT_DETERMINATION,
        stub: true,
      };
    }
    try {
      const out = await this.sdk().send(
        new StartExecutionCommand({
          stateMachineArn: arn,
          name: `preauth-${serviceOrderId}-${Date.now()}`.slice(0, 80),
          input: JSON.stringify({ serviceOrderId, ...input }),
        }),
      );
      return {
        executionArn: out.executionArn ?? `sfn:preauth:${serviceOrderId}`,
        stage: PreauthLifecycleStage.REQUIREMENT_DETERMINATION,
        stub: false,
      };
    } catch (err) {
      this.logger.warn(
        `SFN StartExecution (preauth) failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        executionArn: `stub:preauth:${serviceOrderId}`,
        stage: PreauthLifecycleStage.REQUIREMENT_DETERMINATION,
        stub: true,
        error: true,
      };
    }
  }
}
