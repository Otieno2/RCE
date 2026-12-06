import type {
  ApplianceSnapshot,
  Determination,
  LedgerEvent,
  Ruleset,
} from '@rce/domain';
import { computeAdditionRates, resolveEffectiveEvents, buildEffectiveLedger } from './leakRate.js';
import { evaluateCoverage } from './coverage.js';
import { runLifecycle } from './lifecycle.js';
import { computeChronicWatch } from './chronic.js';

export function evaluateAppliance(input: {
  appliance: ApplianceSnapshot;
  events: LedgerEvent[];
  ruleset: Ruleset;
  asOf: Date;
}): Determination {
  const { appliance, ruleset } = input;
  const asOfIso = input.asOf.toISOString();

  const coverage = evaluateCoverage(appliance, ruleset);
  if (!coverage.covered) {
    return {
      coverage,
      leakRates: [],
      leakEvents: [],
      deadlines: [],
      inspection: { nextDueAt: null, reason: 'not covered' },
      chronicWatch: { ytdLossPct: '0.00', flagged: false, chronic: false },
      warnings: [],
    };
  }

  const effective = resolveEffectiveEvents(input.events);
  const ledger = buildEffectiveLedger(effective, ruleset);
  const rates = computeAdditionRates(appliance, ledger, ruleset);
  const ratesByEventId = new Map(rates.map((r) => [r.event.id, r]));

  const lifecycle = runLifecycle(appliance, effective, ratesByEventId, ruleset, asOfIso);
  const chronicWatch = computeChronicWatch(
    appliance,
    ledger.additions,
    ruleset,
    asOfIso,
  );

  const warnings = rates.flatMap((r) => r.warnings).concat(lifecycle.warnings);

  return {
    coverage,
    leakRates: rates.map((r) => ({
      eventId: r.event.id,
      method: r.method,
      ratePct: r.ratePctStr,
      thresholdPct: r.thresholdPct,
      exceeded: r.exceeded,
    })),
    leakEvents: lifecycle.leakEvents,
    deadlines: lifecycle.deadlines,
    inspection: lifecycle.inspection,
    chronicWatch,
    warnings,
  };
}
