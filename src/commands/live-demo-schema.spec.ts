import {
  AUTH_HISTORY_COLUMNS,
  AUTH_HISTORY_CONSTRAINTS,
  AUTH_HISTORY_INDEXES,
  LIVE_DEMO_REPAIR_REGISTRY,
  buildLiveDemoSchemaContract,
  classifyLiveDemoSchema,
  projectPhysicalSchema,
  repairDefinitionFor,
  type PhysicalSchemaContract,
  type SchemaColumnRow,
} from './live-demo-schema';

const AUTH_TABLE = 'authorization_request_history';

function row(
  table: string,
  column: string,
  overrides: Partial<SchemaColumnRow> = {},
): SchemaColumnRow {
  return {
    table_name: table,
    column_name: column,
    data_type: 'text',
    udt_name: 'text',
    is_nullable: 'YES',
    column_default: null,
    ...overrides,
  };
}

function smallContract(columns: string[]): PhysicalSchemaContract {
  return {
    tables: ['rule'],
    columns: columns.map((column) => ({ table: 'rule', column })),
    indexes: [],
    constraints: [],
    enums: [],
    notRuntimeRequired: [],
  };
}

function authHistoryContract(): PhysicalSchemaContract {
  return {
    tables: [AUTH_TABLE],
    columns: AUTH_HISTORY_COLUMNS.map((column) => ({ table: AUTH_TABLE, column })),
    indexes: AUTH_HISTORY_INDEXES.map((name) => ({ table: AUTH_TABLE, name })),
    constraints: [
      { table: AUTH_TABLE, type: 'PRIMARY KEY', name: AUTH_HISTORY_CONSTRAINTS[0] },
      { table: AUTH_TABLE, type: 'FOREIGN KEY', name: AUTH_HISTORY_CONSTRAINTS[1] },
      { table: AUTH_TABLE, type: 'FOREIGN KEY', name: AUTH_HISTORY_CONSTRAINTS[2] },
    ],
    enums: [],
    notRuntimeRequired: [],
  };
}

function authHistoryColumn(column: string): SchemaColumnRow {
  const definitions: Record<string, Partial<SchemaColumnRow>> = {
    id: { udt_name: 'uuid', is_nullable: 'NO' },
    tenant_id: { udt_name: 'uuid', is_nullable: 'NO' },
    authorization_request_id: { udt_name: 'uuid', is_nullable: 'NO' },
    service_order_id: { udt_name: 'uuid', is_nullable: 'NO' },
    event_type: { udt_name: 'varchar', is_nullable: 'NO', character_maximum_length: 64 },
    version: { udt_name: 'int4', is_nullable: 'NO' },
    actor: { udt_name: 'varchar', is_nullable: 'NO', column_default: "''::character varying", character_maximum_length: 128 },
    correlation_id: { udt_name: 'varchar', is_nullable: 'YES', character_maximum_length: 64 },
    ruleset_hash: { udt_name: 'varchar', is_nullable: 'YES', character_maximum_length: 64 },
    prompt_hash: { udt_name: 'varchar', is_nullable: 'YES', character_maximum_length: 64 },
    payload: { udt_name: 'jsonb', is_nullable: 'NO', column_default: "'{}'::jsonb" },
    created_at: { udt_name: 'timestamp', is_nullable: 'NO', column_default: 'CURRENT_TIMESTAMP', datetime_precision: 3 },
  };
  return row(AUTH_TABLE, column, definitions[column]);
}

function authHistoryIndexes() {
  return AUTH_HISTORY_INDEXES.map((indexname) => ({ tablename: AUTH_TABLE, indexname }));
}

function authHistoryConstraints() {
  return [
    {
      table_name: AUTH_TABLE,
      constraint_name: AUTH_HISTORY_CONSTRAINTS[0],
      constraint_type: 'PRIMARY KEY',
    },
    {
      table_name: AUTH_TABLE,
      constraint_name: AUTH_HISTORY_CONSTRAINTS[1],
      constraint_type: 'FOREIGN KEY',
    },
    {
      table_name: AUTH_TABLE,
      constraint_name: AUTH_HISTORY_CONSTRAINTS[2],
      constraint_type: 'FOREIGN KEY',
    },
  ];
}

describe('live demo physical schema projection', () => {
  it('uses @map/@@map names and excludes relation and ignored fields', () => {
    const contract = projectPhysicalSchema(['LogicalModel'], [
      {
        name: 'LogicalModel',
        dbName: 'physical_table',
        fields: [
          { name: 'id', dbName: 'physical_id', kind: 'scalar', type: 'String' },
          { name: 'logicalValue', dbName: 'physical_value', kind: 'scalar', type: 'String' },
          { name: 'computedValue', dbName: 'computed_value', kind: 'scalar', type: 'Int' },
          { name: 'status', dbName: 'status_code', kind: 'enum', type: 'LogicalStatus' },
          { name: 'relationOnly', kind: 'object', type: 'OtherModel' },
          { name: 'ignoredValue', kind: 'scalar', type: 'String', isIgnored: true },
        ],
      },
      { name: 'OtherModel', dbName: 'other_table', fields: [] },
    ], [{ name: 'LogicalStatus', dbName: 'physical_status' }]);

    expect(contract.tables).toEqual(['physical_table']);
    expect(contract.columns).toEqual([
      { table: 'physical_table', column: 'physical_id' },
      { table: 'physical_table', column: 'physical_value' },
      { table: 'physical_table', column: 'computed_value' },
      { table: 'physical_table', column: 'status_code' },
    ]);
    expect(contract.enums).toEqual(['physical_status']);
    expect(contract.notRuntimeRequired).toEqual(['OtherModel']);
  });

  it('uses only the runtime path and physical compound index names', () => {
    const contract = buildLiveDemoSchemaContract();

    expect(contract.tables).toEqual(expect.arrayContaining([
      'note_section',
      'activity_observation',
      'graduation_cell',
      'shadow_comparison',
    ]));
    expect(contract.indexes).toEqual(expect.arrayContaining([
      { table: 'rule', name: 'rule_tenant_id_code_key' },
      { table: 'rule_version', name: 'rule_version_rule_id_version_key' },
    ]));
    expect(contract.notRuntimeRequired).toEqual(expect.arrayContaining([
      'DictCpt',
      'DictIcd10cm',
      'PreauthOperation',
    ]));
  });

  it('recognizes the canonical generated column and rejects a normal column', () => {
    const definition = repairDefinitionFor('service_order.measured_minutes')!;
    const generated = row('service_order', 'measured_minutes', {
      data_type: 'integer',
      udt_name: 'int4',
      is_nullable: 'YES',
      is_generated: 'ALWAYS',
      generation_expression:
        'floor(EXTRACT(epoch FROM (ended_at - started_at)) / (60)::numeric)::integer',
    });

    expect(definition.precheck).toEqual({
      schema: 'public',
      table: 'service_order',
      column: 'measured_minutes',
    });
    expect(definition.postcheck(generated)).toBe(true);
    expect(definition.postcheck({ ...generated, is_generated: 'NEVER' })).toBe(false);
  });

  it.each([
    {
      object: 'consultation_note.scribe_session_id',
      sourceMigration: '0_squashed_baseline',
      row: row('consultation_note', 'scribe_session_id', {
        data_type: 'uuid', udt_name: 'uuid', is_nullable: 'YES', column_default: null,
      }),
    },
    {
      object: 'service_order.measured_minutes',
      sourceMigration: '20260907120000_wp_saif_ambient_reintegration',
      row: row('service_order', 'measured_minutes', {
        data_type: 'integer', udt_name: 'int4', is_nullable: 'YES', column_default: null,
        is_generated: 'ALWAYS', generation_expression: 'floor(EXTRACT(epoch FROM (ended_at - started_at)) / 60)',
      }),
    },
    {
      object: 'app_user.dha_licence_id',
      sourceMigration: '20260907120000_wp_saif_ambient_reintegration',
      row: row('app_user', 'dha_licence_id', {
        data_type: 'character varying', udt_name: 'varchar', is_nullable: 'YES',
        column_default: null, character_maximum_length: 32,
      }),
    },
    {
      object: 'remittance.era_meta',
      sourceMigration: '0_squashed_baseline',
      row: row('remittance', 'era_meta', {
        data_type: 'jsonb', udt_name: 'jsonb', is_nullable: 'NO', column_default: "'{}'::jsonb",
      }),
    },
    {
      object: 'prior_auth_policy.required_docs',
      sourceMigration: '0_squashed_baseline',
      row: row('prior_auth_policy', 'required_docs', {
        data_type: 'jsonb', udt_name: 'jsonb', is_nullable: 'NO', column_default: "'[]'::jsonb",
      }),
    },
  ])('classifies Aarib drift object $object as a canonical safe repair', ({
    object, sourceMigration, row: actual,
  }) => {
    const [table, column] = object.split('.');
    const contract: PhysicalSchemaContract = {
      tables: [table],
      columns: [{ table, column }],
      indexes: [], constraints: [], enums: [], notRuntimeRequired: [],
    };

    const missing = classifyLiveDemoSchema(contract, [row(table, 'id')], [], [], []);
    expect(missing.safeRepairs).toEqual([
      expect.objectContaining({ object, sourceMigration }),
    ]);
    expect(missing.unsafeRepairs).toEqual([]);

    const present = classifyLiveDemoSchema(contract, [actual], [], [], []);
    expect(present.complete).toBe(true);
    expect(present.safeRepairs).toEqual([]);
  });
});

describe('live demo schema classification safety', () => {
  it('classifies a missing procedure_codes column as a canonical safe repair', () => {
    const audit = classifyLiveDemoSchema(
      smallContract(['id', 'procedure_codes']),
      [row('rule', 'id')],
      [],
      [],
      [],
    );

    expect(audit.missingRequiredObjects).toEqual(['rule.procedure_codes']);
    expect(audit.safeRepairs).toEqual([
      expect.objectContaining({
        object: 'rule.procedure_codes',
        sourceMigration: '20260825_group_k_preauth_p0',
      }),
    ]);
    expect(audit.unsafeRepairs).toEqual([]);
  });

  it('repairs nullable columns and indexes on a partially present history table', () => {
    const columns = AUTH_HISTORY_COLUMNS
      .filter((column) => column !== 'correlation_id')
      .map(authHistoryColumn);
    const indexes = authHistoryIndexes().filter(
      (index) => index.indexname !== AUTH_HISTORY_INDEXES[1],
    );

    const audit = classifyLiveDemoSchema(
      authHistoryContract(),
      columns,
      indexes,
      authHistoryConstraints(),
      [],
    );

    expect(audit.authHistory).toEqual({
      tableExists: true,
      missingColumns: ['correlation_id'],
      mismatchedColumns: [],
      missingIndexes: [AUTH_HISTORY_INDEXES[1]],
      missingConstraints: [],
      safeAdditiveRepairs: [
        'authorization_request_history.correlation_id',
        `index:${AUTH_TABLE}.${AUTH_HISTORY_INDEXES[1]}`,
      ],
      unsafeRepairs: [],
      unsafeRepairReasons: [],
    });
  });

  it('is a no-op when procedure_codes already has the canonical shape', () => {
    const audit = classifyLiveDemoSchema(
      smallContract(['id', 'procedure_codes']),
      [
        row('rule', 'id'),
        row('rule', 'procedure_codes', {
          data_type: 'ARRAY',
          udt_name: '_text',
          is_nullable: 'NO',
          column_default: "'{}'::text[]",
        }),
      ],
      [],
      [],
      [],
    );

    expect(audit.complete).toBe(true);
    expect(audit.safeRepairs).toEqual([]);
  });

  it('marks the backfill-dependent updated_at repair unsafe', () => {
    const contract: PhysicalSchemaContract = {
      tables: ['activity_observation'],
      columns: [
        { table: 'activity_observation', column: 'id' },
        { table: 'activity_observation', column: 'updated_at' },
      ],
      indexes: [],
      constraints: [],
      enums: [],
      notRuntimeRequired: [],
    };
    const audit = classifyLiveDemoSchema(
      contract,
      [row('activity_observation', 'id')],
      [],
      [],
      [],
    );

    expect(audit.safeRepairs).toEqual([]);
    expect(audit.unsafeRepairs).toEqual(['activity_observation.updated_at']);
  });

  it('classifies the runtime history table as an additive canonical repair', () => {
    const contract: PhysicalSchemaContract = {
      tables: ['authorization_request_history'],
      columns: [{ table: 'authorization_request_history', column: 'id' }],
      indexes: [],
      constraints: [{ table: 'authorization_request_history', type: 'PRIMARY KEY' }],
      enums: [],
      notRuntimeRequired: [],
    };

    const audit = classifyLiveDemoSchema(contract, [], [], [], []);

    expect(audit.missingRequiredObjects).toEqual(['table:authorization_request_history']);
    expect(audit.safeRepairs).toEqual([
      expect.objectContaining({
        object: 'table:authorization_request_history',
        sourceMigration: '20260902120000_preauth_operation_and_history',
      }),
    ]);
    expect(audit.unsafeRepairs).toEqual([]);
  });

  it('reports absent-table diagnostics without exposing row data', () => {
    const audit = classifyLiveDemoSchema(authHistoryContract(), [], [], [], []);

    expect(audit.authHistory).toEqual({
      tableExists: false,
      missingColumns: [...AUTH_HISTORY_COLUMNS],
      mismatchedColumns: [],
      missingIndexes: [...AUTH_HISTORY_INDEXES],
      missingConstraints: [...AUTH_HISTORY_CONSTRAINTS],
      safeAdditiveRepairs: ['table:authorization_request_history'],
      unsafeRepairs: [],
      unsafeRepairReasons: [],
    });
  });

  it('keeps a missing required history column unsafe without a data backfill', () => {
    const audit = classifyLiveDemoSchema(
      authHistoryContract(),
      AUTH_HISTORY_COLUMNS.filter((column) => column !== 'event_type').map(authHistoryColumn),
      authHistoryIndexes(),
      authHistoryConstraints(),
      [],
    );

    expect(audit.authHistory.safeAdditiveRepairs).toEqual([]);
    expect(audit.authHistory.unsafeRepairs).toEqual([
      'authorization_request_history.event_type',
    ]);
    expect(audit.authHistory.unsafeRepairReasons).toEqual([{
      object: 'authorization_request_history.event_type',
      reason: 'NOT NULL column has no canonical default for existing rows',
    }]);
  });

  it('reports a canonical history column mismatch as unsafe', () => {
    const columns = AUTH_HISTORY_COLUMNS.map(authHistoryColumn);
    const actor = columns.find((column) => column.column_name === 'actor')!;
    actor.is_nullable = 'YES';

    const audit = classifyLiveDemoSchema(
      authHistoryContract(),
      columns,
      authHistoryIndexes(),
      authHistoryConstraints(),
      [],
    );

    expect(audit.authHistory.mismatchedColumns).toEqual(['actor']);
    expect(audit.authHistory.unsafeRepairs).toEqual([
      'authorization_request_history.actor',
    ]);
  });

  it('reports a canonical history varchar length mismatch as unsafe', () => {
    const columns = AUTH_HISTORY_COLUMNS.map(authHistoryColumn);
    const eventType = columns.find((column) => column.column_name === 'event_type')!;
    eventType.character_maximum_length = 128;

    const audit = classifyLiveDemoSchema(
      authHistoryContract(),
      columns,
      authHistoryIndexes(),
      authHistoryConstraints(),
      [],
    );

    expect(audit.authHistory.mismatchedColumns).toEqual(['event_type']);
    expect(audit.authHistory.unsafeRepairs).toEqual([
      'authorization_request_history.event_type',
    ]);
  });

  it('reports a missing history constraint as unsafe pending data validation', () => {
    const constraints = authHistoryConstraints().filter(
      (constraint) => constraint.constraint_name !== AUTH_HISTORY_CONSTRAINTS[1],
    );
    const audit = classifyLiveDemoSchema(
      authHistoryContract(),
      AUTH_HISTORY_COLUMNS.map(authHistoryColumn),
      authHistoryIndexes(),
      constraints,
      [],
    );

    expect(audit.authHistory.missingConstraints).toEqual([AUTH_HISTORY_CONSTRAINTS[1]]);
    expect(audit.authHistory.unsafeRepairs).toEqual([
      `constraint:${AUTH_TABLE}.${AUTH_HISTORY_CONSTRAINTS[1]}`,
    ]);
  });

  it('never contains Prisma migration-history operations', () => {
    const repairText = LIVE_DEMO_REPAIR_REGISTRY
      .map((definition) => `${definition.object}\n${definition.ddl}`)
      .join('\n');

    expect(repairText).not.toContain('_prisma_migrations');
    expect(repairText).not.toMatch(/migrate\s+deploy/i);
  });
});
