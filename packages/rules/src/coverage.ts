import type { ApplianceSnapshot, Ruleset } from '@rce/domain';

export function evaluateCoverage(
  appliance: ApplianceSnapshot,
  ruleset: Ruleset,
): { covered: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (appliance.status !== 'active') {
    reasons.push(`appliance_status_${appliance.status}`);
  }
  const gwp = appliance.refrigerant_gwp_ar4;
  if (gwp !== undefined && gwp <= ruleset.applicability.min_gwp_exclusive) {
    reasons.push(
      `gwp_${gwp}_not_above_${ruleset.applicability.min_gwp_exclusive}`,
    );
  }
  if (
    appliance.subsector &&
    ruleset.applicability.excluded_subsectors.includes(appliance.subsector)
  ) {
    reasons.push(`subsector_${appliance.subsector}_excluded`);
  }
  if (
    appliance.full_charge_lbs < ruleset.applicability.min_full_charge_lbs
  ) {
    reasons.push(
      `full_charge_below_${ruleset.applicability.min_full_charge_lbs}_lbs`,
    );
  }
  return { covered: reasons.length === 0, reasons };
}
