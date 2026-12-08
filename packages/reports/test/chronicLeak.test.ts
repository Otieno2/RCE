import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applianceSnapshotSchema, ledgerEventSchema, rulesetSchema, type LedgerEvent, type Ruleset } from '@rce/domain';
import {
  buildChronicLeakPayload,
  hasBlockingIssues,
  validateChronicLeakPayload,
  type ChronicLeakValidateContext,
} from '../src/chronicLeak.js';

const ruleset = rulesetSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../rulesets/AIM_ER_R_2026.1.0.json', import.meta.url), 'utf8'),
  ),
);

const APPLIANCE_ID = '01940000-0000-7000-8000-00000000c001';
const OTHER_ID = '01940000-0000-7000-8000-00000000c002';

const appliance = applianceSnapshotSchema.parse({
  id: APPLIANCE_ID,
  unique_description: 'Rack A',
  appliance_type: 'commercial_refrigeration',
  refrigerant_code: 'R-404A',
  full_charge_lbs: 200,
  full_charge_method: 'factory_nameplate',
  leak_calc_method: 'rolling_average',
  commissioned_on: '2025-01-01T00:00:00.000Z',
  charge_revisions: [],
});

const notCovered = applianceSnapshotSchema.parse({
  id: OTHER_ID,
  unique_description: 'Rack B',
  appliance_type: 'other',
  refrigerant_code: 'R-600A',
  full_charge_lbs: 12,
  full_charge_method: 'calculated',
  leak_calc_method: 'rolling_average',
  charge_revisions: [],
});

function addEvent(id: string, occurredAt: string, lbs: number, warnings: string[] = []): LedgerEvent {
  return ledgerEventSchema.parse({
    id,
    event_type: 'refrigerant_add',
    occurred_at: occurredAt,
    quantity_lbs: lbs,
    warnings,
  });
}

const events = new Map<string, LedgerEvent[]>([
  [
    APPLIANCE_ID,
    [
      addEvent('01940000-0000-7000-8000-00000000d001', '2026-02-10T00:00:00.000Z', 30),
      addEvent('01940000-0000-7000-8000-00000000d002', '2026-06-15T00:00:00.000Z', 45),
    ],
  ],
  [OTHER_ID, [addEvent('01940000-0000-7000-8000-00000000d003', '2026-04-01T00:00:00.000Z', 2)]],
]);

const org = {
  name: 'Acme Cold Storage Inc',
  contactName: 'Dana Ruiz',
  contactPhone: '+1-555-0100',
  contactEmail: 'compliance@acmecold.example',
};
const site = {
  name: 'Acme Plant 2',
  street: '400 Industrial Way',
  city: 'Columbus',
  state: 'OH',
  zip: '43215',
};

const refrigerantLookup = (code: string) =>
  code === 'R-404A'
    ? {
        code,
        components: [
          { code: 'R-125', pct: 44 },
          { code: 'R-143a', pct: 52 },
          { code: 'R-134a', pct: 4 },
        ],
      }
    : { code };

function buildExtra(
  overrides: Partial<Parameters<typeof buildChronicLeakPayload>[0]> = {},
): Parameters<typeof buildChronicLeakPayload>[0] {
  return {
    org,
    site,
    appliances: [appliance],
    eventsByApplianceId: events,
    causeOfLossByApplianceId: new Map([
      [APPLIANCE_ID, 'Fitting failures caused losses on 2026-02-10 and 2026-06-15.'],
    ]),
    repairActionsByApplianceId: new Map([
      [APPLIANCE_ID, 'Replaced fitting gaskets and pressure-tested both circuits.'],
    ]),
    refrigerantLookup,
    ruleset,
    year: 2026,
    ...overrides,
  };
}

function context(
  overrides: Partial<ChronicLeakValidateContext> = {},
): ChronicLeakValidateContext {
  return {
    coveredApplianceIds: new Set([APPLIANCE_ID]),
    applianceIdByDescription: new Map([['Rack A', APPLIANCE_ID]]),
    eventsByApplianceId: events,
    ocrUnconfirmedChargeApplianceIds: new Set<string>(),
    ...overrides,
  };
}

describe('buildChronicLeakPayload', () => {
  it('builds a §8.6 payload with year-bounded additions and blended refrigerant components', () => {
    const payload = buildChronicLeakPayload(buildExtra());
    expect(payload.appliances).toHaveLength(1);
    const a = payload.appliances[0]!;
    expect(a.uniqueDescription).toBe('Rack A');
    expect(a.additions).toEqual([
      { date: '2026-02-10', lbs: '30.00' },
      { date: '2026-06-15', lbs: '45.00' },
    ]);
    expect(a.refrigerantComponents).toBe('R-125 44%, R-143a 52%, R-134a 4%');
    expect(a.fullChargeLbs).toBe('200.00');
    expect(Number(a.annualLossPct)).toBeCloseTo(37.5, 2);
    expect(payload.reportingYear).toBe(2026);
  });

  it('uses the charge revision effective before year end for full charge', () => {
    const revised = { ...appliance, full_charge_lbs: 150 };
    const payload = buildChronicLeakPayload(
      buildExtra({ appliances: [revised] }),
    );
    expect(payload.appliances[0]!.fullChargeLbs).toBe('150.00');
  });

  it('skips appliances with no additions in the covered year', () => {
    const payload = buildChronicLeakPayload(
      buildExtra({
        eventsByApplianceId: new Map([
          [APPLIANCE_ID, [addEvent('01940000-0000-7000-8000-00000000d004', '2025-12-20T00:00:00.000Z', 30)]],
        ]),
      }),
    );
    expect(payload.appliances).toHaveLength(0);
  });

  it('derives column U/V plan state from a filed retrofit plan (plan_active)', () => {
    const planEvents: LedgerEvent[] = [
      addEvent('01940000-0000-7000-8000-00000000f001', '2026-02-01T00:00:00.000Z', 50),
      ledgerEventSchema.parse({
        id: '01940000-0000-7000-8000-00000000f002',
        event_type: 'leak_repair',
        occurred_at: '2026-03-01T00:00:00.000Z',
        payload: { elect_plan: true },
      }),
      ledgerEventSchema.parse({
        id: '01940000-0000-7000-8000-00000000f003',
        event_type: 'note',
        occurred_at: '2026-03-15T00:00:00.000Z',
        payload: { plan_date: '2026-03-15T00:00:00.000Z' },
      }),
    ];
    const payload = buildChronicLeakPayload(
      buildExtra({ eventsByApplianceId: new Map([[APPLIANCE_ID, planEvents]]) }),
    );
    expect(payload.appliances).toHaveLength(1);
    const a = payload.appliances[0]!;
    expect(a.retrofitPlan).toBe('Y');
    // plan_date 2026-03-15 + completion_years 1 (365 days).
    expect(a.anticipatedCompletionOn).toBe('2027-03-15');
  });

  it('reports retrofitPlan N when no plan has been filed', () => {
    const payload = buildChronicLeakPayload(buildExtra());
    const a = payload.appliances[0]!;
    expect(a.retrofitPlan).toBe('N');
    expect(a.anticipatedCompletionOn).toBeNull();
  });
});

describe('validateChronicLeakPayload', () => {
  it('returns no issues for a complete, human-reviewed payload', () => {
    const payload = buildChronicLeakPayload(buildExtra());
    const issues = validateChronicLeakPayload(payload, context());
    expect(issues).toEqual([]);
    expect(hasBlockingIssues(issues)).toBe(false);
  });

  it('blocks when more than six additions are recorded', () => {
    const manyEvents: LedgerEvent[] = [];
    for (let i = 1; i <= 7; i++) {
      manyEvents.push(
        addEvent(
          `01940000-0000-7000-8000-00000000e00${i}`,
          `2026-01-${String(10 + i).padStart(2, '0')}T00:00:00.000Z`,
          5,
        ),
      );
    }
    const payload = buildChronicLeakPayload(
      buildExtra({
        eventsByApplianceId: new Map([[APPLIANCE_ID, manyEvents]]),
        causeOfLossByApplianceId: new Map([
          [APPLIANCE_ID, 'Chronic fitting losses on 2026-01-11 through 2026-01-17.'],
        ]),
      }),
    );
    const issues = validateChronicLeakPayload(payload, context());
    const overMax = issues.find((i) => i.code === 'additions.over_max');
    expect(overMax?.severity).toBe('blocker');
    expect(overMax?.message).toContain('Contact EPA before filing');
  });

  it('blocks empty narratives and narratives missing addition dates', () => {
    const payload = buildChronicLeakPayload(
      buildExtra({ causeOfLossByApplianceId: new Map(), repairActionsByApplianceId: new Map() }),
    );
    const issues = validateChronicLeakPayload(payload, context());
    const codes = issues.filter((i) => i.severity === 'blocker').map((i) => i.code);
    expect(codes).toContain('narrative.cause_empty');
    expect(codes).toContain('narrative.repairs_empty');

    const missingDate = buildChronicLeakPayload(
      buildExtra({
        causeOfLossByApplianceId: new Map([
          [APPLIANCE_ID, 'Losses occurred during 2026; see service log.'],
        ]),
      }),
    );
    const issues2 = validateChronicLeakPayload(missingDate, context());
    expect(issues2.map((i) => i.code)).toContain('narrative.cause_missing_date');
  });

  it('blocks appliances with unresolved event warnings', () => {
    const warned = new Map(events);
    warned.set(APPLIANCE_ID, [
      addEvent('01940000-0000-7000-8000-00000000d001', '2026-02-10T00:00:00.000Z', 30, ['backfilled']),
      addEvent('01940000-0000-7000-8000-00000000d002', '2026-06-15T00:00:00.000Z', 45),
    ]);
    const payload = buildChronicLeakPayload(buildExtra({ eventsByApplianceId: warned }));
    const issues = validateChronicLeakPayload(payload, context({ eventsByApplianceId: warned }));
    expect(issues.some((i) => i.code === 'data_quality.unreviewed_warnings' && i.severity === 'blocker')).toBe(true);
  });

  it('blocks OCR-derived full charges that were never confirmed', () => {
    const payload = buildChronicLeakPayload(buildExtra());
    const issues = validateChronicLeakPayload(
      payload,
      context({ ocrUnconfirmedChargeApplianceIds: new Set([APPLIANCE_ID]) }),
    );
    expect(issues.some((i) => i.code === 'data_quality.ocr_unconfirmed' && i.severity === 'blocker')).toBe(true);
  });

  it('warns (not blocks) when an appliance is not covered by the ruleset', () => {
    const payload = buildChronicLeakPayload(
      buildExtra({
        appliances: [notCovered],
        causeOfLossByApplianceId: new Map([[OTHER_ID, 'Rack B lost charge on 2026-04-01.']]),
        repairActionsByApplianceId: new Map([[OTHER_ID, 'Replaced the expansion valve.']]),
      }),
    );
    const issues = validateChronicLeakPayload(
      payload,
      context({
        applianceIdByDescription: new Map([[notCovered.unique_description ?? '', OTHER_ID]]),
      }),
    );
    expect(hasBlockingIssues(issues)).toBe(false);
    expect(issues.map((i) => i.code)).toContain('coverage.not_covered');
  });
});
