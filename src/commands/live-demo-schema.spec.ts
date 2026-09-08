import {
  LIVE_DEMO_REPAIR_REGISTRY,
  buildLiveDemoSchemaContract,
  classifyLiveDemoSchema,
  projectPhysicalSchema,
  repairDefinitionFor,
  type PhysicalSchemaContract,
  type SchemaColumnRow,
} from './live-demo-schema';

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

  it('never contains Prisma migration-history operations', () => {
    const repairText = LIVE_DEMO_REPAIR_REGISTRY
      .map((definition) => `${definition.object}\n${definition.ddl}`)
      .join('\n');

    expect(repairText).not.toContain('_prisma_migrations');
    expect(repairText).not.toMatch(/migrate\s+deploy/i);
  });
});
