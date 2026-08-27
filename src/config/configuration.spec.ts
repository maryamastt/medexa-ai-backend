import { buildDatabaseUrl } from './configuration';

describe('buildDatabaseUrl', () => {
  it('is exported for all database clients', () => {
    expect(typeof buildDatabaseUrl).toBe('function');
  });

  it('preserves an explicit DATABASE_URL', () => {
    expect(
      buildDatabaseUrl({
        DATABASE_URL: 'postgresql://local/database',
        DB_HOST: 'ignored',
      }),
    ).toBe('postgresql://local/database');
  });

  it('builds an encoded SSL URL from database fields', () => {
    expect(
      buildDatabaseUrl({
        DB_HOST: 'database.internal',
        DB_PORT: '5433',
        DB_NAME: 'medexa',
        DB_USER: 'app user',
        DB_PASSWORD: 'p@ss/word',
      }),
    ).toBe(
      'postgresql://app%20user:p%40ss%2Fword@database.internal:5433/medexa?sslmode=require',
    );
  });

  it('uses port 5432 when DB_PORT is absent', () => {
    expect(
      buildDatabaseUrl({
        DB_HOST: 'database.internal',
        DB_NAME: 'medexa',
        DB_USER: 'app',
        DB_PASSWORD: 'secret',
      }),
    ).toContain('@database.internal:5432/medexa');
  });

  it('returns undefined when database fields are incomplete', () => {
    expect(
      buildDatabaseUrl({
        DB_HOST: 'database.internal',
        DB_NAME: 'medexa',
        DB_USER: 'app',
      }),
    ).toBeUndefined();
  });
});
