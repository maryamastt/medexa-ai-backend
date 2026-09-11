import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DriftObjectResult, LiveAuroraCatalogSnapshot, SemanticIndexRow } from './live-aurora-drift';
import { repairDefinitionFor, type SchemaColumnRow } from './live-demo-schema';
import { canonicalRcmSql, RCM_SCHEMA_CONTRACTS, rcmColumnMatches } from './rcm-seed-schema';
import { RCM_SEED_PREREQUISITES, type SeedPrerequisite } from './rcm-seed-required-schema';

/** Catalog shape only. Prisma client-generated UUIDs are not database defaults. */
export function seedPrerequisiteColumnShape(contract: SeedPrerequisite): SchemaColumnRow {
  const sql = contract.columnSql!;
  const parsed = /^("\w+"|DOUBLE PRECISION|\w+)(?:\((\d+)(?:,(\d+))?\))?/.exec(sql);
  if (!parsed) throw new Error(`Unsupported prerequisite declaration: ${contract.object}`);
  const types: Record<string, string> = { UUID: 'uuid', TEXT: 'text', JSONB: 'jsonb', TIMESTAMP: 'timestamp',
    VARCHAR: 'varchar', BOOLEAN: 'bool', INTEGER: 'int4', BYTEA: 'bytea', DATE: 'date', DECIMAL: 'numeric', 'DOUBLE PRECISION': 'float8' };
  const enumType = parsed[1].startsWith('"');
  const udt = enumType ? parsed[1].slice(1, -1) : types[parsed[1]];
  if (!udt) throw new Error(`Unsupported prerequisite type: ${contract.object}`);
  const rawDefault = / DEFAULT (.*)$/.exec(sql)?.[1] ?? null;
  const cast = enumType ? parsed[1] : udt === 'varchar' ? 'character varying' : udt;
  const columnDefault = rawDefault?.startsWith("'") ? `${rawDefault}::${cast}` : rawDefault;
  return { table_name: contract.table, column_name: contract.name, data_type: udt, udt_name: udt,
    udt_schema: enumType ? 'public' : 'pg_catalog', domain_name: null,
    is_nullable: sql.includes('NOT NULL') ? 'NO' : 'YES', column_default: columnDefault, is_identity: 'NO', is_generated: 'NEVER',
    character_maximum_length: udt === 'varchar' ? Number(parsed[2]) : null,
    datetime_precision: udt === 'timestamp' ? Number(parsed[2]) : null,
    numeric_precision: udt === 'numeric' ? Number(parsed[2]) : null,
    numeric_scale: udt === 'numeric' ? Number(parsed[3]) : null };
}

export function seedPrerequisiteColumnMatches(contract: SeedPrerequisite, actual: SchemaColumnRow): boolean {
  const expected = seedPrerequisiteColumnShape(contract);
  const defaults = [expected.column_default];
  if (expected.column_default === 'CURRENT_TIMESTAMP') defaults.push('now()');
  if (expected.udt_name === 'numeric' && expected.column_default != null) defaults.push(`(${expected.column_default})`);
  return actual.udt_name === expected.udt_name && actual.udt_schema === expected.udt_schema
    && actual.domain_name === null && actual.is_identity === 'NO' && actual.is_generated === 'NEVER' && actual.is_nullable === expected.is_nullable
    && defaults.some((d) => canonicalRcmSql(d) === canonicalRcmSql(actual.column_default))
    && ['character_maximum_length', 'datetime_precision', 'numeric_precision', 'numeric_scale'].every((name) => {
      const key = name as keyof SchemaColumnRow;
      return expected[key] == null || actual[key] != null && Number(actual[key]) === Number(expected[key]);
    });
}

/** Restricted Boolean parser retains grouping/precedence; never strips all parentheses.
 * PostgreSQL adds text casts to varchar comparisons and literal strings when deparsing. */
export function seedCheckExpressionTree(expression: string): string | null {
  try {
    const input = expression.trim().replace(/^CHECK\s*/i, '');
    const tokens: string[] = [];
    const lexer = /\s*("(?:""|[^"])+"|'(?:''|[^'])*'|::|<>|>=|<=|[=(),]|\w+)\s*/gy;
    let cursor = 0;
    while (cursor < input.length) {
      lexer.lastIndex = cursor;
      const match = lexer.exec(input);
      if (!match) return null;
      tokens.push(match[1]); cursor = lexer.lastIndex;
    }
    let pos = 0;
    const peek = () => tokens[pos]?.toLowerCase();
    const take = (value: string) => { if (peek() !== value) throw new Error('unexpected expression'); pos++; };
    const primary = (): unknown => {
      let value: unknown;
      const token = tokens[pos++];
      if (!token) throw new Error('missing expression');
      if (token === '(') { value = or(); take(')'); }
      else if (token.startsWith("'")) value = ['literal', token];
      else if (/^\w+$/.test(token) || /^"\w+"$/.test(token)) {
        const name = token.replace(/^"|"$/g, '').toLowerCase();
        if (peek() === '(') { take('('); value = ['call', name, or()]; take(')'); }
        else value = ['atom', name];
      } else throw new Error('unsupported expression');
      if (peek() === '::') { take('::'); take('text'); }
      return value;
    };
    const comparison = (): unknown => {
      const left = primary();
      if (peek() === 'is') {
        take('is'); const negated = peek() === 'not'; if (negated) take('not'); take('null');
        return ['is-null', negated, left];
      }
      if (['=', '<>', '>=', '<='].includes(peek())) { const op = tokens[pos++]; return [op, left, primary()]; }
      return left;
    };
    const not = (): unknown => peek() === 'not' ? (take('not'), ['not', not()]) : comparison();
    const and = (): unknown => { let left = not(); while (peek() === 'and') { take('and'); left = ['and', left, not()]; } return left; };
    const or = (): unknown => { let left = and(); while (peek() === 'or') { take('or'); left = ['or', left, and()]; } return left; };
    const tree = or();
    return pos === tokens.length ? JSON.stringify(tree) : null;
  } catch { return null; }
}

export function classifySeedPrerequisites(snapshot: LiveAuroraCatalogSnapshot): DriftObjectResult[] {
  const columns = new Map(snapshot.columns.map((c) => [`${c.table_name}.${c.column_name}`, c]));
  const columnContracts = new Map(RCM_SEED_PREREQUISITES.filter((c) => c.kind === 'column').map((c) => [c.object, c]));
  const repairableColumns = new Map(RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'column').map((c) => [c.object, c]));
  const tableExists = (table: string) => snapshot.tables.includes(table)
    && snapshot.rcmRelations?.some((r) => r.name === table && ['r', 'p'].includes(r.kind)) === true;
  const validColumns = (table: string, names: string[]) => names.every((name) => {
    const object = `${table}.${name}`, actual = columns.get(object), contract = columnContracts.get(object);
    if (!actual) return false;
    if (contract) return seedPrerequisiteColumnMatches(contract, actual);
    const repairable = repairableColumns.get(object);
    if (repairable) return rcmColumnMatches(repairable, actual);
    return repairDefinitionFor(object)?.postcheck(actual) === true;
  });
  const validKey = (table: string, names: string[], index?: SemanticIndexRow) => {
    const valid = (i: SemanticIndexRow) => i.table_name === table && i.is_unique && i.is_valid
      && i.is_immediate === true && i.canonical_semantics === true && !i.nulls_not_distinct
      && i.predicate === null && i.expressions === null && i.key_columns.join(',') === names.join(',');
    return index ? valid(index) : snapshot.indexes.some(valid);
  };
  return RCM_SEED_PREREQUISITES.map((contract): DriftObjectResult => {
    let compliant = false, actualName: string | null = null;
    if (contract.kind === 'enum') {
      const actual = snapshot.rcmEnums?.find((e) => e.type_name === contract.name);
      compliant = actual?.labels.join(',') === contract.enumLabels!.join(','); actualName = actual ? contract.name : null;
    } else if (tableExists(contract.table)) {
      if (contract.kind === 'table') { compliant = true; actualName = contract.table; }
      else if (contract.kind === 'column') {
        const actual = columns.get(contract.object);
        compliant = actual !== undefined && seedPrerequisiteColumnMatches(contract, actual); actualName = actual?.column_name ?? null;
      } else if (contract.kind === 'index') {
        const match = snapshot.indexes.find((i) => validKey(contract.table, contract.columns!, i));
        compliant = match !== undefined && validColumns(contract.table, contract.columns!); actualName = match?.index_name ?? null;
      } else {
        const actual = snapshot.rcmConstraints?.find((c) => c.table_name === contract.table && c.constraint_name === contract.name);
        actualName = actual?.constraint_name ?? null;
        if (actual?.validated && !actual.deferrable) {
          if (contract.kind === 'primary_key') compliant = actual.constraint_type === 'p'
            && actual.columns.join(',') === contract.columns!.join(',') && validColumns(contract.table, contract.columns!)
            && contract.columns!.every((c) => columns.get(`${contract.table}.${c}`)?.is_nullable === 'NO')
            && validKey(contract.table, contract.columns!);
          if (contract.kind === 'foreign_key') {
            const actions: Record<string, string> = { CASCADE: 'c', RESTRICT: 'r', 'SET NULL': 'n', 'NO ACTION': 'a' };
            const child = columns.get(`${contract.table}.${contract.columns![0]}`);
            const reference = columns.get(`${contract.referenceTable}.${contract.referenceColumn}`);
            compliant = actual.constraint_type === 'f' && actual.columns.join(',') === contract.columns!.join(',')
              && actual.foreign_schema === 'public' && actual.foreign_table === contract.referenceTable
              && actual.foreign_columns.join(',') === contract.referenceColumn
              && actual.on_delete === actions[contract.onDelete!] && actual.on_update === actions[contract.onUpdate!]
              && tableExists(contract.referenceTable!) && validColumns(contract.table, contract.columns!)
              && validColumns(contract.referenceTable!, [contract.referenceColumn!])
              && child?.udt_name === reference?.udt_name && child?.udt_schema === reference?.udt_schema
              && validKey(contract.referenceTable!, [contract.referenceColumn!]);
          }
          if (contract.kind === 'check') {
            const expected = seedCheckExpressionTree(contract.expression!);
            compliant = actual.constraint_type === 'c' && expected !== null && seedCheckExpressionTree(actual.definition) === expected;
          }
        }
      }
    }
    return { object: contract.object, kind: contract.kind, sourceMigration: contract.sourceMigration,
      classification: compliant ? 'PRESENT_COMPLIANT' : 'UNSAFE_REQUIRES_DATA_ACTION', repairDdlHash: null,
      actualDatabaseName: actualName,
      reason: compliant ? 'Exact authoritative core prerequisite semantics match; verification-only contract'
        : `${contract.justification}; required catalog shape is missing, unavailable or incompatible` };
  });
}

export async function verifySeedPrerequisiteSources(root: string): Promise<void> {
  const sources = new Map<string, string>();
  for (const migration of new Set(RCM_SEED_PREREQUISITES.map((c) => c.sourceMigration))) {
    sources.set(migration, await readFile(resolve(root, 'prisma/migrations', migration, 'migration.sql'), 'utf8'));
  }
  for (const contract of RCM_SEED_PREREQUISITES) {
    const source = sources.get(contract.sourceMigration)!;
    if (contract.kind === 'column') {
      const table = source.match(new RegExp(`CREATE TABLE "${contract.table}" \\([\\s\\S]*?\\n\\);`))?.[0];
      const declaration = table?.match(new RegExp(`^\\s*"${contract.name}" (.*?)(?:,)?$`, 'm'))?.[1];
      if (declaration !== contract.columnSql) throw new Error(`Core prerequisite source changed: ${contract.object}`);
    } else if (!contract.sourceText || !canonicalRcmSql(source).includes(canonicalRcmSql(contract.sourceText))) {
      throw new Error(`Core prerequisite source changed: ${contract.object}`);
    }
    if (contract.statements.length !== 0) throw new Error(`External prerequisite must never authorize DDL: ${contract.object}`);
  }
}
