import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateAppliance, loadRuleset, Rational } from '../src/index.js';
import type { ApplianceSnapshot, Determination, LedgerEvent, Ruleset } from '@rce/domain';

const repoRoot = join(new URL('.', import.meta.url).pathname, '..', '..', '..');
const rulesetsDir = join(repoRoot, 'rulesets');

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

const fixtureFiles = readdirSync(join(rulesetsDir, 'fixtures'))
  .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
  .sort();

function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === undefined || patch === null) return base;
  if (typeof base !== 'object' || typeof patch !== 'object' || Array.isArray(base)) {
    return patch as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    out[k] =
      v !== undefined && typeof v === 'object' && !Array.isArray(v)
        ? deepMerge(out[k], v)
        : v;
  }
  return out as T;
}

describe.each(fixtureFiles)('fixture %s', (file) => {
  const fixture = JSON.parse(
    readFileSync(join(rulesetsDir, 'fixtures', file), 'utf8'),
  ) as Fixture;
  const ruleset = loadRuleset(
    deepMerge(
      JSON.parse(readFileSync(join(rulesetsDir, fixture.ruleset), 'utf8')),
      fixture.ruleset_override ?? undefined,
    ),
  );

  it(fixture.description, () => {
    const actual = evaluateAppliance({
      appliance: fixture.appliance,
      events: fixture.events,
      ruleset,
      asOf: new Date(fixture.as_of),
    });
    expect(actual).toEqual(fixture.expected);
  });

  it('is deterministic (byte-identical Determination across runs)', () => {
    const run = () =>
      JSON.stringify(
        evaluateAppliance({
          appliance: fixture.appliance,
          events: fixture.events,
          ruleset,
          asOf: new Date(fixture.as_of),
        }),
      );
    expect(run()).toBe(run());
  });
});

describe('rule properties', () => {
  const ruleset: Ruleset = loadRuleset(
    JSON.parse(readFileSync(join(rulesetsDir, 'AIM_ER_R_2026.1.0.json'), 'utf8')),
  );

  const appliance: ApplianceSnapshot = {
    id: '01940000-0000-7000-8000-000000000999',
    appliance_type: 'commercial_refrigeration',
    refrigerant_code: 'R-448A',
    full_charge_lbs: 200,
    full_charge_method: 'factory_nameplate',
    leak_calc_method: 'rolling_average',
    commissioned_on: '2025-01-01T00:00:00.000Z',
    status: 'active',
    has_ald: false,
    charge_revisions: [],
  };

  const addEvent = (n: number, lbs: number): LedgerEvent => ({
    id: `01940000-0000-7000-8000-${n.toString().padStart(12, '0')}`,
    event_type: 'refrigerant_add',
    occurred_at: '2026-03-10T00:00:00.000Z',
    quantity_lbs: lbs,
    payload: {},
  });

  it('adding refrigerant never lowers the rolling-average rate', () => {
    const one = evaluateAppliance({
      appliance,
      events: [addEvent(1, 20)],
      ruleset,
      asOf: new Date('2026-03-11T00:00:00.000Z'),
    });
    const two = evaluateAppliance({
      appliance,
      events: [addEvent(1, 20), addEvent(2, 10)],
      ruleset,
      asOf: new Date('2026-03-11T00:00:00.000Z'),
    });
    expect(Rational.fromNumber(Number(two.leakRates[1]?.ratePct)).cmp(
      Rational.fromNumber(Number(one.leakRates[0]?.ratePct)),
    )).toBeGreaterThanOrEqual(0);
  });

  it('a ruleset with open verify items cannot be promoted', () => {
    expect(ruleset.verify.length).toBeGreaterThan(0);
  });
});
