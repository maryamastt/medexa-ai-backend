/** Local compatibility entry point; the production implementation ships in dist/commands. */
import { runSeedCli } from '../src/commands/seed-rcm-mock-data';
export * from '../src/commands/seed-rcm-mock-data';

if (require.main === module) {
  void runSeedCli();
}
