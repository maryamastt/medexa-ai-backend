import { readFileSync, readdirSync } from 'fs';
import { resolve } from 'path';

const schema = readFileSync(resolve(__dirname, '../prisma/schema.prisma'), 'utf8');
const tables = [...schema.matchAll(/@@map\("([^"]+)"\)/g)].map((m) => m[1]);

const docDir = resolve(__dirname, '../../.cursor/tmp-pdf-extract');
const docFiles = readdirSync(docDir).filter((f) => f.endsWith('.txt'));
const corpus = docFiles
  .map((f) => readFileSync(resolve(docDir, f), 'utf8'))
  .join('\n');

/** Only explicit doc renames — not conceptual prose. */
const ALIASES: Record<string, string[]> = {
  eligibility_benefit: ['benefit_line'],
  supporting_document: ['supporting_doc'],
  supporting_doc: ['supporting_document'],
  learning_event: ['learning_feed'],
  facility: ['ref_facility'],
};

function mentioned(table: string): boolean {
  const names = [table, ...(ALIASES[table] ?? [])];
  return names.some((name) => {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('`' + esc + '`', 'i').test(corpus)
      || new RegExp(`(?<![a-z0-9_])${esc}(?![a-z0-9_])`, 'i').test(corpus);
  });
}

const missing = tables.filter((t) => !mentioned(t)).sort();

console.log(JSON.stringify({
  schemaTableCount: tables.length,
  notMentionedByTableNameInAnyOfFourDocs: {
    count: missing.length,
    tables: missing,
  },
}, null, 2));
