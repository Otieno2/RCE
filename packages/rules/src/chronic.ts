import type { ApplianceSnapshot, LedgerEvent, Ruleset } from '@rce/domain';
import { Rational, pctOf } from './decimal.js';
import { chargeAt } from './leakRate.js';
import { calendarYearStart } from './time.js';

export function computeChronicWatch(
  appliance: ApplianceSnapshot,
  additions: LedgerEvent[],
  ruleset: Ruleset,
  asOfIso: string,
): { ytdLossPct: string; flagged: boolean; chronic: boolean } {
  const start = Date.parse(calendarYearStart(asOfIso));
  let total = Rational.fromInt(0);
  for (const a of additions) {
    if (Date.parse(a.occurred_at) >= start) {
      total = total.add(Rational.fromNumber(a.quantity_lbs as number));
    }
  }
  const charge = chargeAt(appliance, asOfIso);
  const ytd = pctOf(total, charge);
  const watch = Rational.fromNumber(ruleset.chronic_leak.watch_pct_of_full_charge);
  const chronic = Rational.fromNumber(ruleset.chronic_leak.loss_pct_of_full_charge);
  return {
    ytdLossPct: ytd.toFixedString(2),
    flagged: ytd.cmp(watch) >= 0,
    chronic: ytd.cmp(chronic) >= 0,
  };
}
