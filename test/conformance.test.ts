import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Table } from '../src/rules/table.js';
import { resolve } from '../src/rules/resolve.js';
import { inferCollaboration, validate } from '../src/rules/collaboration.js';
import { renderCreditLine } from '../src/rules/credit.js';

const dir = fileURLToPath(new URL('../conformance/', import.meta.url));
const table = Table.load(join(dir, 'table.json'));

/** expect is a subset match; warnings and errors compare as exact sets (conformance/README.md). */
function subset(expect: unknown, actual: unknown, path = ''): string[] {
  if (expect && typeof expect === 'object' && !Array.isArray(expect)) {
    if (!actual || typeof actual !== 'object') return [`${path}: expected object, got ${JSON.stringify(actual)}`];
    return Object.entries(expect).flatMap(([k, v]) =>
      k in (actual as object) ? subset(v, (actual as Record<string, unknown>)[k], `${path}.${k}`) : [`${path}.${k}: missing`]);
  }
  if (path.endsWith('warnings') || path.endsWith('errors')) {
    const a = [...(actual as string[])].sort(); const e = [...(expect as string[])].sort();
    return JSON.stringify(a) === JSON.stringify(e) ? [] : [`${path}: expected ${JSON.stringify(e)}, got ${JSON.stringify(a)}`];
  }
  return JSON.stringify(expect) === JSON.stringify(actual) ? [] : [`${path}: expected ${JSON.stringify(expect)}, got ${JSON.stringify(actual)}`];
}

for (const file of readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'table.json').sort()) {
  const doc = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { area: string; cases: { id: string; input: Record<string, unknown>; params?: Record<string, unknown>; expect: unknown }[] };
  for (const c of doc.cases) {
    test(`${file} ${c.id}`, () => {
      const params = c.params ?? {};
      let actual: unknown;
      switch (doc.area) {
        case 'matchSystem': case 'resolveModel': case 'kind':
          actual = resolve(table, c.input.contributor as never); break;
        case 'collaboration':
          actual = 'contributors' in c.input
            ? { collaboration: inferCollaboration(table, c.input.contributors as never, (params.mixedDefault as never) ?? 'humanPrimary') }
            : { errors: validate(table, c.input.provenance, params as never) };
          break;
        case 'creditLine':
          actual = { line: renderCreditLine(table, c.input.provenance as never, params as never) }; break;
        default: throw new Error(`unknown area ${doc.area}`);
      }
      const errs = subset(c.expect, actual);
      assert.deepEqual(errs, [], errs.join('; '));
    });
  }
}
