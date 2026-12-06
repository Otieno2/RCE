import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateAppliance, loadRuleset } from '../src/index.js';
import type { ApplianceSnapshot, Determination, LedgerEvent, Ruleset } from '@rce/domain';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const rulesetsDir = join(repoRoot, 'rulesets');
const fixturesDir = join(rulesetsDir, 'fixtures');

type Fixture = {
  name: string;
  description: string;
  ruleset: string;
  ruleset_override?: Record<string, unknown> | null;
  appliance: ApplianceSnapshot;
  events: LedgerEvent[];
  as_of: string;
  expected: Determination;
};

function deepMerge<T>(base: T, patch: Partial<T>): T {
  if (patch === undefined || patch === null) return base;
  if (typeof base !== 'object' || typeof patch !== 'object' || Array.isArray(base)) {
    return patch as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    out[k] = v !== undefined && typeof v === 'object' && !Array.isArray(v)
      ? deepMerge(out[k], v as Record<string, unknown>)
      : v;
  }
  return out as T;
}

function runFixture(path: string): { name: string; ok: boolean; diff?: string } {
  const fixture = JSON.parse(readFileSync(path, 'utf8')) as Fixture;
  const ruleset = loadRuleset(
    deepMerge(
      JSON.parse(readFileSync(join(rulesetsDir, fixture.ruleset), 'utf8')),
      fixture.ruleset_override ?? undefined,
    ),
  );
  const actual = evaluateAppliance({
    appliance: fixture.appliance,
    events: fixture.events,
    ruleset,
    asOf: new Date(fixture.as_of),
  });
  const expected = fixture.expected;
  const a = JSON.stringify(actual, null, 2);
  const e = JSON.stringify(expected, null, 2);
  if (a !== e) {
    return { name: fixture.name, ok: false, diff: `--- expected\n${e}\n+++ actual\n${a}` };
  }
  return { name: fixture.name, ok: true };
}

const files = readdirSync(fixturesDir).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort();
let failed = 0;
for (const f of files) {
  const r = runFixture(join(fixturesDir, f));
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${f}  ${r.name}`);
  if (!r.ok) {
    failed++;
    console.log(r.diff);
  }
}
writeFileSync(
  join(fixturesDir, '.last-run.state'),
  JSON.stringify({ files: files.length, failed, ran_at: 'deterministic' }, null, 2),
);
if (failed > 0) {
  console.error(`\n${failed}/${files.length} fixture(s) failed`);
  process.exit(1);
}
console.log(`\n${files.length}/${files.length} fixtures passed (device/server parity: identical Determination JSON)`);
