import { randomUUID } from 'node:crypto';
import type { LedgerEvent, Ruleset } from '@rce/domain';
import { evaluateAppliance, resolveEffectiveEvents } from '@rce/rules';
import { markStaleReportsForEvent } from './reportsService.js';
import type { Repo, StoredAppliance } from './repo.js';

const RULE_REFS: Record<string, string> = {
  repair_due: '84.106(d)',
  initial_verification_due: '84.106(e)',
  followup_verification_due: '84.106(e)',
  inspection_due: '84.106(g)',
  plan_due: '84.106(h)',
  retrofit_complete_due: '84.106(h)',
  relief_window_ends: '84.106(h)',
  extension_window_ends: '84.106(f)',
  chronic_report_due: '84.106(j)',
  ald_audit_due: '84.106(i)',
};

export async function recomputeAppliance(
  repo: Repo,
  appliance: StoredAppliance,
  ruleset: Ruleset,
  rulesetSha256: string,
  causedByEventId: string | null,
  asOf: Date,
): Promise<void> {
  const events = await repo.listEventsForAppliance(appliance.id);
  const determination = evaluateAppliance({
    appliance,
    events: resolveEffectiveEvents(events),
    ruleset,
    asOf,
  });

  const existing = (await repo.listLeakEventsForOrg(appliance.ownerOrgId)).filter(
    (e) => e.applianceId === appliance.id,
  );

  for (const state of determination.leakEvents) {
    const prior = existing.find((e) => e.trigger_event_id === state.trigger_event_id);
    const id = prior?.id ?? randomUUID();
    const closed = state.status.startsWith('resolved_') || state.status === 'void';
    await repo.upsertLeakEvent({
      ...state,
      id,
      ownerOrgId: appliance.ownerOrgId,
      siteId: appliance.siteId,
      applianceId: appliance.id,
      closed,
    });
    if (!prior || prior.status !== state.status) {
      await repo.insertLeakTransition({
        leakEventId: id,
        fromStatus: prior?.status ?? null,
        toStatus: state.status,
        causedByEventId,
        ruleRef: RULE_REFS['repair_due'] ?? null,
      });
    }
    void RULE_REFS;
  }

  await repo.replaceDeadlines(
    appliance.id,
    determination.deadlines.map((d) => ({
      ownerOrgId: appliance.ownerOrgId,
      siteId: appliance.siteId,
      applianceId: appliance.id,
      kind: d.kind,
      due_at: d.due_at,
      status: 'open' as const,
      rule_ref: d.rule_ref,
      rulesetSha256,
    })),
  );

  await repo.appendAudit({
    ownerOrgId: appliance.ownerOrgId,
    actorUserId: null,
    actorOrgId: null,
    action: 'determination_recomputed',
    entityType: 'appliance',
    entityId: appliance.id,
    details: {
      rulesetSha256,
      causedByEventId,
      leakEvents: determination.leakEvents.length,
      deadlines: determination.deadlines.length,
      warnings: determination.warnings,
    },
  });

  if (causedByEventId) {
    const trigger = events.find((e) => e.id === causedByEventId);
    if (trigger) {
      await markStaleReportsForEvent(repo, appliance.ownerOrgId, appliance.siteId, trigger.occurred_at);
    }
  }
}
