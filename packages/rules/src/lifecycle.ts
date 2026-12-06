import type {
  ApplianceSnapshot,
  DeadlineSpec,
  InspectionRule,
  LeakCalcMethod,
  LeakEventState,
  LedgerEvent,
  Ruleset,
} from '@rce/domain';
import { addDays, addMonths } from './time.js';
import type { AdditionContext } from './leakRate.js';

const RULE_REPAIR = '84.106(d)';
const RULE_VERIFICATION = '84.106(e)';
const RULE_INSPECTION = '84.106(g)';
const RULE_PLAN = '84.106(h)';

type OpenEvent = LeakEventState & { repairLogged: boolean };

function repairWindowDays(
  ruleset: Ruleset,
  appliance: ApplianceSnapshot,
  payload: Record<string, unknown>,
): number {
  const industrial = appliance.appliance_type === 'industrial_process_refrigeration';
  if (industrial && payload['industrial_shutdown'] === true) {
    return ruleset.repair.window_days_industrial_shutdown;
  }
  return ruleset.repair.window_days;
}

function inspectionRuleFor(
  ruleset: Ruleset,
  appliance: ApplianceSnapshot,
): InspectionRule | undefined {
  return ruleset.inspections.find(
    (r) =>
      r.applies_to.includes(appliance.appliance_type) &&
      appliance.full_charge_lbs >= r.min_lbs &&
      (r.max_lbs_exclusive === undefined ||
        appliance.full_charge_lbs < r.max_lbs_exclusive),
  );
}

export type LifecycleResult = {
  leakEvents: LeakEventState[];
  deadlines: DeadlineSpec[];
  inspection: { nextDueAt: string | null; reason: string };
  warnings: string[];
};

export function runLifecycle(
  appliance: ApplianceSnapshot,
  events: LedgerEvent[],
  ratesByEventId: Map<string, AdditionContext>,
  ruleset: Ruleset,
  asOfIso: string,
): LifecycleResult {
  const deadlines: DeadlineSpec[] = [];
  const warnings: string[] = [];
  const leakEvents: LeakEventState[] = [];
  let open: OpenEvent | null = null;
  let inspectionNextDue: string | null = null;
  let inspectionReason = 'no resolved leak event';
  const aldSuppress =
    ruleset.ald.suppress_inspections &&
    appliance.has_ald &&
    appliance.ald_in_service_on !== undefined;

  const closeEvent = (status: LeakEventState['status'], atIso: string) => {
    if (!open) return;
    const { repairLogged: _r, ...rest } = open;
    const closed: LeakEventState = { ...rest, status };
    leakEvents.push(closed);
    open = null;
    return { closed, atIso };
  };

  for (const e of events) {
    const rate = ratesByEventId.get(e.id);

    if (e.event_type === 'refrigerant_add' && rate?.exceeded) {
      if (open) {
        warnings.push(
          `addition ${e.id} exceeded threshold while leak event already open; existing event unchanged`,
        );
        continue;
      }
      const windowDays = repairWindowDays(ruleset, appliance, e.payload);
      const repairDueAt = addDays(e.occurred_at, windowDays);
      open = {
        trigger_event_id: e.id,
        exceeded_at: e.occurred_at,
        leak_rate_pct: rate.ratePctStr,
        calc_method: rate.method,
        threshold_pct: rate.thresholdPct,
        repair_window_days: windowDays,
        repair_due_at: repairDueAt,
        status: 'repair_due',
        repairLogged: false,
      };
      deadlines.push({
        kind: 'repair_due',
        due_at: repairDueAt,
        rule_ref: RULE_REPAIR,
      });
      continue;
    }

    if (!open) continue;

    if (e.event_type === 'leak_repair') {
      open.repairLogged = true;
      if (e.payload['elect_plan'] === true) {
        const planDue = addDays(e.occurred_at, ruleset.retrofit_retirement.plan_due_days);
        open.status = 'plan_required';
        open.plan_due_on = planDue;
        deadlines.push({
          kind: 'plan_due',
          due_at: planDue,
          rule_ref: RULE_PLAN,
        });
      }
      continue;
    }

    if (e.event_type === 'verification_initial' && open.status === 'repair_due') {
      if (e.payload['passed'] === false) {
        warnings.push(`initial verification ${e.id} failed; repair window continues`);
        continue;
      }
      open.status = 'verification_pending';
      const anchor =
        ruleset.verification.anchor === 'repair' ? open.repair_due_at : e.occurred_at;
      const followupDue = addDays(
        anchor,
        ruleset.verification.followup_days_after_initial_pass,
      );
      deadlines.push({
        kind: 'followup_verification_due',
        due_at: followupDue,
        rule_ref: RULE_VERIFICATION,
      });
      continue;
    }

    if (e.event_type === 'verification_followup' && open.status === 'verification_pending') {
      if (e.payload['passed'] === false) {
        warnings.push(`follow-up verification ${e.id} failed; repeat tests allowed`);
        open.status = 'repair_due';
        continue;
      }
      const resolvedAt = e.occurred_at;
      closeEvent('resolved_repaired', resolvedAt);
      if (aldSuppress) {
        inspectionReason = 'suppressed: ALD in service (V-9)';
      } else {
        const rule = inspectionRuleFor(ruleset, appliance);
        if (rule) {
          inspectionNextDue = addMonths(resolvedAt, rule.cadence.months);
          inspectionReason = `inspections every ${rule.cadence.months} months; clears after ${rule.clear_after_clean_periods} clean periods`;
          deadlines.push({
            kind: 'inspection_due',
            due_at: inspectionNextDue,
            rule_ref: RULE_INSPECTION,
          });
        }
      }
      continue;
    }

    if (e.payload['plan_date'] !== undefined && open.status === 'plan_required') {
      const planDate = String(e.payload['plan_date']);
      open.status = 'plan_active';
      open.plan_date = planDate;
      const completionDue = addDays(
        planDate,
        Math.round(ruleset.retrofit_retirement.completion_years * 365),
      );
      const reliefUntil = addDays(
        planDate,
        ruleset.retrofit_retirement.relief_window_days,
      );
      open.completion_due_on = completionDue;
      open.relief_eligible_until = reliefUntil;
      deadlines.push({
        kind: 'retrofit_complete_due',
        due_at: completionDue,
        rule_ref: RULE_PLAN,
      });
      deadlines.push({
        kind: 'relief_window_ends',
        due_at: reliefUntil,
        rule_ref: RULE_PLAN,
      });
      continue;
    }

    if (open.status === 'plan_active') {
      if (e.payload['completion_date'] !== undefined || e.event_type === 'retirement') {
        closeEvent('resolved_retired', e.occurred_at);
        continue;
      }
      if (e.payload['relief_requested'] === true) {
        closeEvent('resolved_relief', e.occurred_at);
        continue;
      }
    }
  }

  if (open && open.status === 'repair_due' && Date.parse(asOfIso) > Date.parse(open.repair_due_at)) {
    const planDue = addDays(open.repair_due_at, ruleset.retrofit_retirement.plan_due_days);
    open.status = 'plan_required';
    open.plan_due_on = planDue;
    deadlines.push({
      kind: 'plan_due',
      due_at: planDue,
      rule_ref: RULE_PLAN,
    });
  }

  if (open) {
    const { repairLogged: _r, ...rest } = open;
    leakEvents.push(rest);
  }

  return { leakEvents, deadlines, inspection: { nextDueAt: inspectionNextDue, reason: inspectionReason }, warnings };
}

export function repairWindowDaysForTests(
  ruleset: Ruleset,
  appliance: ApplianceSnapshot,
): number {
  return repairWindowDays(ruleset, appliance, {});
}

export type { LeakCalcMethod };
