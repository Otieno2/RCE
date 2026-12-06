import type {
  ApplianceSnapshot,
  LedgerEvent,
  LeakCalcMethod,
  Ruleset,
} from '@rce/domain';
import { Rational, pctOf } from './decimal.js';

const MS_PER_DAY = 86_400_000;
const PRIOR_WINDOW_DAYS = 365n;

export type AdditionContext = {
  event: LedgerEvent;
  chargeLbs: Rational;
  method: LeakCalcMethod;
  thresholdPct: number;
  ratePct: Rational;
  ratePctStr: string;
  exceeded: boolean;
  warnings: string[];
};

export type EffectiveLedger = {
  additions: LedgerEvent[];
  calcMethodChanges: Map<string, LeakCalcMethod>;
};

export function resolveEffectiveEvents(events: LedgerEvent[]): LedgerEvent[] {
  const voided = new Set(
    events
      .filter((e) => e.amendment_kind === 'void')
      .map((e) => e.amends_event_id),
  );
  const corrections = new Map<string, LedgerEvent>();
  for (const e of events) {
    if (e.amendment_kind === 'correction' && e.amends_event_id) {
      corrections.set(e.amends_event_id, e);
    }
  }
  const effective: LedgerEvent[] = [];
  for (const e of events) {
    if (e.amendment_kind === 'void' || e.amendment_kind === 'correction') continue;
    if (voided.has(e.id)) continue;
    effective.push(corrections.get(e.id) ?? e);
  }
  effective.sort(
    (a, b) =>
      Date.parse(a.occurred_at) - Date.parse(b.occurred_at) ||
      (a.id < b.id ? -1 : 1),
  );
  return effective;
}

export function isAddition(e: LedgerEvent, ruleset: Ruleset): boolean {
  if (e.event_type !== 'refrigerant_add') return false;
  if (!e.quantity_lbs || e.quantity_lbs <= 0) return false;
  const de = e.payload['destruction_efficiency_pct'];
  if (
    e.payload['purged'] === true &&
    typeof de === 'number' &&
    de >= ruleset.purged_refrigerant.min_destruction_efficiency_pct
  ) {
    return false;
  }
  return true;
}

export function buildEffectiveLedger(
  events: LedgerEvent[],
  ruleset: Ruleset,
): EffectiveLedger {
  const calcMethodChanges = new Map<string, LeakCalcMethod>();
  for (const e of events) {
    if (e.event_type === 'calc_method_change') {
      const m = e.payload['new_method'];
      if (m === 'annualizing' || m === 'rolling_average') {
        calcMethodChanges.set(e.occurred_at, m);
      }
    }
  }
  return { additions: events.filter((e) => isAddition(e, ruleset)), calcMethodChanges };
}

export function chargeAt(
  appliance: ApplianceSnapshot,
  atIso: string,
): Rational {
  const at = Date.parse(atIso);
  let lbs = appliance.full_charge_lbs;
  for (const rev of appliance.charge_revisions) {
    if (Date.parse(rev.effective_at) <= at) {
      lbs = rev.full_charge_lbs;
    }
  }
  return Rational.fromNumber(lbs);
}

export function methodAt(
  appliance: ApplianceSnapshot,
  ledger: EffectiveLedger,
  atIso: string,
): LeakCalcMethod {
  const at = Date.parse(atIso);
  let method = appliance.leak_calc_method;
  for (const [iso, m] of ledger.calcMethodChanges) {
    if (Date.parse(iso) <= at) method = m;
  }
  return method;
}

export function thresholdFor(ruleset: Ruleset, appliance: ApplianceSnapshot): number {
  const t = ruleset.leak_rate.thresholds_pct[appliance.appliance_type];
  if (t === undefined) {
    throw new Error(`no threshold for appliance type ${appliance.appliance_type}`);
  }
  return t;
}

function exceeds(
  rate: Rational,
  thresholdPct: number,
  comparison: 'exceeds' | 'at_or_exceeds',
): boolean {
  const t = Rational.fromNumber(thresholdPct);
  return comparison === 'exceeds' ? rate.cmp(t) > 0 : rate.cmp(t) >= 0;
}

function daysBetween(fromIso: string, toIso: string): bigint {
  const ms = Date.parse(toIso) - Date.parse(fromIso);
  const days = ms / MS_PER_DAY;
  if (days >= 1) return BigInt(Math.floor(days));
  return 1n;
}

export function computeAdditionRates(
  appliance: ApplianceSnapshot,
  ledger: EffectiveLedger,
  ruleset: Ruleset,
): AdditionContext[] {
  const comparison = ruleset.leak_rate.comparison;
  const out: AdditionContext[] = [];
  const additions = ledger.additions;

  for (let i = 0; i < additions.length; i++) {
    const event = additions[i] as LedgerEvent;
    const warnings: string[] = [];
    const charge = chargeAt(appliance, event.occurred_at);
    const method = methodAt(appliance, ledger, event.occurred_at);
    const thresholdPct = thresholdFor(ruleset, appliance);
    const lbs = Rational.fromNumber(event.quantity_lbs as number);

    let rate: Rational;
    if (method === 'annualizing') {
      let anchor: string | undefined;
      const prev = i > 0 ? additions[i - 1] : undefined;
      if (prev) {
        anchor = prev.occurred_at;
      } else if (
        ruleset.leak_rate.first_addition_anchor === 'commissioned_on' &&
        appliance.commissioned_on
      ) {
        anchor = appliance.commissioned_on;
      }
      if (!anchor) {
        warnings.push(
          'first_addition_anchor_unresolved: days since last addition set to 1 (V-1 open)',
        );
        rate = pctOf(lbs, charge).mul(Rational.fromInt(365));
      } else {
        const days = daysBetween(anchor, event.occurred_at);
        rate = pctOf(lbs, charge)
          .mul(Rational.fromInt(365))
          .div(Rational.fromInt(days));
      }
    } else {
      const windowStartMs =
        Date.parse(event.occurred_at) - Number(PRIOR_WINDOW_DAYS) * MS_PER_DAY;
      let total = Rational.fromInt(0);
      for (const a of additions) {
        const t = Date.parse(a.occurred_at);
        if (t <= Date.parse(event.occurred_at) && t > windowStartMs) {
          total = total.add(Rational.fromNumber(a.quantity_lbs as number));
        }
      }
      rate = pctOf(total, charge);
    }

    out.push({
      event,
      chargeLbs: charge,
      method,
      thresholdPct,
      ratePct: rate,
      ratePctStr: rate.toFixedString(2),
      exceeded: exceeds(rate, thresholdPct, comparison),
      warnings,
    });
  }
  return out;
}
