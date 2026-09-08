import 'dotenv/config';
import {
  LivePipelineE2eError,
  runLivePipelineE2e,
} from '../src/commands/run-live-pipeline-e2e';

runLivePipelineE2e().catch((error: unknown) => {
  console.error(
    `FAIL_STAGE=${error instanceof LivePipelineE2eError ? error.code : 'E2E_FAILED'}`,
  );
  console.error(error instanceof Error ? error.message : 'Unknown E2E failure');
  process.exitCode = 1;
});
