import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import * as ts from 'typescript';
import { verifyLiveAuroraAuthoritativeSources } from './live-aurora-drift';

const root = resolve(__dirname, '../..');
const commands = ['seed-rcm-mock-data', 'audit-live-aurora-drift', 'remediate-live-demo'];

describe('RCM runner packaging', () => {
  it('uses only the lockfile install and carries compiled commands and all verified sources', async () => {
    const dockerfile = readFileSync(resolve(root, 'Dockerfile'), 'utf8');
    const dependencyStage = dockerfile.split('FROM node:22-alpine AS build')[0];
    expect(dependencyStage).toMatch(/^RUN npm ci\s*$/m);
    expect(dependencyStage).not.toMatch(/npm install|\|\|/);
    const runner = dockerfile.split('FROM node:22-alpine AS runner')[1];
    expect(runner).toContain('COPY --from=build /app/dist ./dist');
    expect(runner).toContain('COPY --from=build /app/prisma/schema.prisma ./prisma/schema.prisma');
    expect(runner).toContain('COPY --from=build /app/prisma/migrations ./prisma/migrations');
    expect(runner).toContain('CMD ["node", "dist/main.js"]');
    const ignored = readFileSync(resolve(root, '.dockerignore'), 'utf8').split(/\r?\n/);
    expect(ignored).not.toContain('src');
    expect(ignored).not.toContain('prisma');
    expect(ignored).not.toContain('prisma/migrations');
    // Executes every shared source verifier against the exact files copied into
    // the runner; no catalog reads or database clients are involved.
    await expect(verifyLiveAuroraAuthoritativeSources(root)).resolves.toBeDefined();
  });

  it('includes each command in the production TypeScript program at dist/commands', () => {
    const config = ts.readConfigFile(resolve(root, 'tsconfig.build.json'), ts.sys.readFile);
    expect(config.error).toBeUndefined();
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    expect(parsed.errors).toEqual([]);
    const normalize = (path: string) => path.replace(/\\/g, '/');
    const files = new Set(parsed.fileNames.map(normalize));
    for (const command of commands) {
      expect(files.has(normalize(resolve(root, 'src/commands', `${command}.ts`)))).toBe(true);
    }
    expect(normalize(parsed.options.outDir!)).toBe(normalize(resolve(root, 'dist')));
    expect(JSON.parse(readFileSync(resolve(root, 'nest-cli.json'), 'utf8')).sourceRoot).toBe('src');
  });

  it.each(commands)('%s --help exits before database initialization', (command) => {
    // CI tests run before the Docker build. Transpile the actual CLI via ts-node,
    // and make attempted client/pool construction or network access fatal.
    // The built dist entrypoints are separately exercised after npm run build.
    const code = `
      const Module = require('node:module');
      const originalLoad = Module._load;
      const fail = () => { throw new Error('HELP_ATTEMPTED_DATABASE_OR_NETWORK'); };
      Module._load = function(name, parent, isMain) {
        const result = originalLoad.call(this, name, parent, isMain);
        if (name === 'pg') return { ...result, Pool: fail, Client: fail };
        if (name === '@prisma/client') return { ...result, PrismaClient: fail };
        if (/[/\\\\]prisma\\.service$/.test(name)) return { ...result, PrismaService: fail };
        return result;
      };
      require('node:net').Socket.prototype.connect = fail;
      require('node:http').request = fail;
      require('node:https').request = fail;
      require('ts-node/register/transpile-only');
      process.argv = [process.execPath, ${JSON.stringify(resolve(root, 'src/commands', `${command}.ts`))}, '--help'];
      Module.runMain();
    `;
    const result = spawnSync(process.execPath, ['-e', code], {
      cwd: root, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, DATABASE_URL: '', AURORA_DATABASE_URL: '',
        TEST_DATABASE_URL: '', DB_AUTH_MODE: '', DB_HOST: '',
        PRISMA_ENABLE_IN_JEST: 'false', AWS_EC2_METADATA_DISABLED: 'true' },
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).not.toContain('HELP_ATTEMPTED_DATABASE_OR_NETWORK');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Usage:/i);
  });
});
