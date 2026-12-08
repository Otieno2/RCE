import type { ApplianceSnapshot, LedgerEvent, Ruleset } from '@rce/domain';
import { Rational, evaluateAppliance, resolveEffectiveEvents } from '@rce/rules';

export type ReportInputOrg = {
  name: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
};

export type ReportInputSite = {
  name: string;
  street: string;
  city: string;
  state: string;
  zip: string;
};

export type ReportAddition = {
  date: string;
  lbs: string;
};

export type ReportAppliance = {
  uniqueDescription: string;
  applianceType: string;
  refrigerantType: string;
  refrigerantComponents?: string;
  fullChargeLbs: string;
  fullChargeMethod: string;
  annualLossPct: string;
  additions: ReportAddition[];
  lastFollowupTestOn: string | null;
  /** EPA form column U: whether a retrofit/retirement plan is on file for the appliance. */
  retrofitPlan: 'Y' | 'N';
  /** EPA form column V: anticipated retrofit/retirement completion date (plan due date). */
  anticipatedCompletionOn: string | null;
  causeOfLoss: string;
  repairActions: string;
};

export type ChronicLeakPayload = {
  company: string;
  reportingYear: number;
  ownerOperator: { name: string; phone: string; email: string };
  facility: { name: string; street: string; city: string; state: string; zip: string };
  appliances: ReportAppliance[];
};

export type ValidationIssue = {
  severity: 'blocker' | 'warning';
  code: string;
  message: string;
  appliance?: string;
};

export type RefrigerantInfo = {
  code: string;
  components?: { code: string; pct: number }[] | null;
};

export type ChronicLeakBuildInput = {
  org: ReportInputOrg;
  site: ReportInputSite;
  appliances: ApplianceSnapshot[];
  eventsByApplianceId: Map<string, LedgerEvent[]>;
  causeOfLossByApplianceId: Map<string, string>;
  repairActionsByApplianceId: Map<string, string>;
  refrigerantLookup: (code: string) => RefrigerantInfo | undefined;
  ruleset: Ruleset;
  year: number;
};

export type ChronicLeakValidateContext = {
  coveredApplianceIds: Set<string>;
  applianceIdByDescription: Map<string, string>;
  eventsByApplianceId: Map<string, LedgerEvent[]>;
  ocrUnconfirmedChargeApplianceIds: Set<string>;
};

const MAX_ADDITIONS_PER_APPLIANCE = 6;

function yearBounds(year: number): { startMs: number; endMs: number } {
  return { startMs: Date.UTC(year, 0, 1), endMs: Date.UTC(year + 1, 0, 1) };
}

function dateOnly(iso: string): string {
  return iso.slice(0, 10);
}

function formatLbs(lbs: number): string {
  return Rational.fromNumber(lbs).toFixedString(2);
}

function chargeAtYearEnd(appliance: ApplianceSnapshot, asOfMs: number): number {
  let lbs = appliance.full_charge_lbs;
  for (const rev of appliance.charge_revisions) {
    if (Date.parse(rev.effective_at) <= asOfMs) {
      lbs = rev.full_charge_lbs;
    }
  }
  return lbs;
}

export function buildChronicLeakPayload(input: ChronicLeakBuildInput): ChronicLeakPayload {
  const { startMs, endMs } = yearBounds(input.year);
  const asOf = new Date(Date.UTC(input.year, 11, 31, 23, 59, 59));

  const appliances: ReportAppliance[] = [];
  for (const appliance of input.appliances) {
    const events = resolveEffectiveEvents(input.eventsByApplianceId.get(appliance.id) ?? []);
    const yearAdditions = events.filter((e) => {
      const t = Date.parse(e.occurred_at);
      return (
        e.event_type === 'refrigerant_add' &&
        !!e.quantity_lbs && e.quantity_lbs > 0 &&
        t >= startMs && t < endMs
      );
    });
    if (yearAdditions.length === 0) continue;

    const determination = evaluateAppliance({
      appliance,
      events,
      ruleset: input.ruleset,
      asOf,
    });

    let lastFollowup: string | null = null;
    for (const e of events) {
      if (e.event_type === 'verification_followup' && e.payload['passed'] === true) {
        lastFollowup = e.occurred_at;
      }
    }

    // Retrofit/retirement plan state is server-owned derived data: a plan
    // exists once a leak event has a plan_date (status plan_active), and the
    // anticipated completion date is the completion deadline the rules
    // engine derived from the plan filing.
    const planStates = determination.leakEvents.filter((le) => le.plan_date !== undefined);
    const completionDates = planStates
      .map((le) => le.completion_due_on)
      .filter((d): d is string => d !== undefined)
      .sort();

    const refrigerant = input.refrigerantLookup(appliance.refrigerant_code);
    const components = refrigerant?.components
      ?.map((c) => `${c.code} ${c.pct}%`)
      .join(', ');

    appliances.push({
      uniqueDescription: appliance.unique_description ?? appliance.id,
      applianceType: appliance.appliance_type,
      refrigerantType: appliance.refrigerant_code,
      ...(components ? { refrigerantComponents: components } : {}),
      fullChargeLbs: formatLbs(chargeAtYearEnd(appliance, asOf.getTime())),
      fullChargeMethod: appliance.full_charge_method,
      annualLossPct: determination.chronicWatch.ytdLossPct,
      additions: yearAdditions.map((e) => ({
        date: dateOnly(e.occurred_at),
        lbs: formatLbs(e.quantity_lbs as number),
      })),
      lastFollowupTestOn: lastFollowup ? dateOnly(lastFollowup) : null,
      retrofitPlan: planStates.length > 0 ? 'Y' : 'N',
      anticipatedCompletionOn:
        completionDates.length > 0 ? dateOnly(completionDates.at(-1) as string) : null,
      causeOfLoss: input.causeOfLossByApplianceId.get(appliance.id) ?? '',
      repairActions: input.repairActionsByApplianceId.get(appliance.id) ?? '',
    });
  }

  return {
    company: input.org.name,
    reportingYear: input.year,
    ownerOperator: {
      name: input.org.contactName,
      phone: input.org.contactPhone,
      email: input.org.contactEmail,
    },
    facility: {
      name: input.site.name,
      street: input.site.street,
      city: input.site.city,
      state: input.site.state,
      zip: input.site.zip,
    },
    appliances,
  };
}

export function validateChronicLeakPayload(
  payload: ChronicLeakPayload,
  context: ChronicLeakValidateContext,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!payload.company.trim()) {
    issues.push({ severity: 'blocker', code: 'required.company', message: 'Section 1 company name is required.' });
  }
  if (!Number.isInteger(payload.reportingYear) || payload.reportingYear <= 0) {
    issues.push({ severity: 'blocker', code: 'required.reporting_year', message: 'Reporting year is required.' });
  }
  for (const [field, label] of [
    [payload.ownerOperator.name, 'owner/operator name'],
    [payload.ownerOperator.phone, 'owner/operator phone'],
    [payload.ownerOperator.email, 'owner/operator email'],
  ] as const) {
    if (!field.trim()) {
      issues.push({ severity: 'blocker', code: 'required.owner_contact', message: `Section 1 ${label} is required.` });
    }
  }
  for (const [field, label] of [
    [payload.facility.name, 'facility name'],
    [payload.facility.street, 'facility street'],
    [payload.facility.city, 'facility city'],
    [payload.facility.state, 'facility state'],
    [payload.facility.zip, 'facility ZIP'],
  ] as const) {
    if (!field.trim()) {
      issues.push({ severity: 'blocker', code: 'required.facility', message: `Section 2 ${label} is required.` });
    }
  }

  if (payload.appliances.length === 0) {
    issues.push({
      severity: 'blocker',
      code: 'required.appliances',
      message: 'Section 3 requires at least one appliance with additions in the covered year.',
    });
  }

  for (const appliance of payload.appliances) {
    const id = appliance.uniqueDescription;
    const applianceId = context.applianceIdByDescription.get(id);

    if (appliance.additions.length > MAX_ADDITIONS_PER_APPLIANCE) {
      issues.push({
        severity: 'blocker',
        code: 'additions.over_max',
        message: `The form supports six additions per appliance; ${appliance.additions.length} recorded. Contact EPA before filing.`,
        appliance: id,
      });
    }
    if (!appliance.fullChargeMethod.trim()) {
      issues.push({
        severity: 'blocker',
        code: 'data_quality.full_charge_method',
        message: 'Full-charge method is missing.',
        appliance: id,
      });
    }
    if (applianceId && context.ocrUnconfirmedChargeApplianceIds.has(applianceId)) {
      issues.push({
        severity: 'blocker',
        code: 'data_quality.ocr_unconfirmed',
        message: 'An OCR-derived full charge was never confirmed by a person.',
        appliance: id,
      });
    }
    for (const addition of appliance.additions) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(addition.date) || !(Number(addition.lbs) > 0)) {
        issues.push({
          severity: 'blocker',
          code: 'additions.malformed',
          message: 'Each addition needs a valid date and a positive quantity in pounds.',
          appliance: id,
        });
        break;
      }
    }

    if (applianceId) {
      const hasUnreviewed = (context.eventsByApplianceId.get(applianceId) ?? []).some(
        (e) => e.warnings.length > 0,
      );
      if (hasUnreviewed) {
        issues.push({
          severity: 'blocker',
          code: 'data_quality.unreviewed_warnings',
          message: 'Events with unresolved warnings (for example future-dated or backfilled) must be reviewed first.',
          appliance: id,
        });
      }
      if (!context.coveredApplianceIds.has(applianceId)) {
        issues.push({
          severity: 'warning',
          code: 'coverage.not_covered',
          message: 'Appliance is not covered under the ruleset in force for the covered year; it will be excluded.',
          appliance: id,
        });
      }
    }

    if (!appliance.causeOfLoss.trim()) {
      issues.push({
        severity: 'blocker',
        code: 'narrative.cause_empty',
        message: 'Section 4 cause of refrigerant loss must be edited by a person.',
        appliance: id,
      });
    } else {
      for (const addition of appliance.additions) {
        if (!appliance.causeOfLoss.includes(addition.date)) {
          issues.push({
            severity: 'blocker',
            code: 'narrative.cause_missing_date',
            message: `Cause of loss must reference each addition date; missing ${addition.date}.`,
            appliance: id,
          });
        }
      }
    }
    if (!appliance.repairActions.trim()) {
      issues.push({
        severity: 'blocker',
        code: 'narrative.repairs_empty',
        message: 'Section 4 repair actions taken must be edited by a person.',
        appliance: id,
      });
    }
  }

  return issues;
}

export function hasBlockingIssues(issues: ValidationIssue[]): boolean {
  return issues.some((i) => i.severity === 'blocker');
}

export const BUSINESS_CONTACT_REMINDER =
  'Contact details must be business contacts only. Facility names must match between sections.';
