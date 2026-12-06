import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import type { LedgerEvent, Ruleset } from '@rce/domain';
import type {
  FileRecord,
  Organization,
  ReportRecord,
  Repo,
  ServiceRelationship,
  Site,
  StoredAppliance,
  StoredDeadline,
  StoredLeakEvent,
} from './repo.js';

type EventRow = {
  id: string;
  event_type: string;
  occurred_at: Date;
  quantity_lbs: string | null;
  quantity_input: unknown;
  payload: unknown;
  warnings: string[];
  amends_event_id: string | null;
  amendment_kind: string | null;
};

type ChargeRevisionRow = {
  full_charge_lbs: string;
  method: string;
  effective_at: Date;
};

type ApplianceRow = {
  id: string;
  owner_org_id: string;
  site_id: string;
  unique_description: string;
  appliance_type: string;
  subsector: string | null;
  refrigerant_code: string;
  gwp_ar4: string | null;
  full_charge_lbs: string;
  full_charge_method: string;
  leak_calc_method: string;
  commissioned_on: Date | string | null;
  status: string;
  has_ald: boolean;
  ald_in_service_on: Date | string | null;
  ocr_unconfirmed: boolean;
};

type LeakEventRow = {
  id: string;
  owner_org_id: string;
  site_id: string;
  appliance_id: string;
  trigger_event_id: string;
  exceeded_at: Date;
  leak_rate_pct: string;
  calc_method: string;
  threshold_pct: string;
  repair_window_days: number;
  repair_due_at: Date;
  status: string;
  plan_due_on: Date | string | null;
  plan_date: Date | string | null;
  completion_due_on: Date | string | null;
  relief_eligible_until: Date | string | null;
  closed_at: Date | null;
};

type FileRow = {
  id: string;
  owner_org_id: string;
  kind: string;
  storage_key: string;
  sha256: string;
  mime_type: string;
  size_bytes: string | number;
  status: string;
  captured_at: Date | null;
  uploaded_at: Date | null;
  captured_by: string | null;
};

type DeadlineRow = {
  id: string;
  owner_org_id: string;
  site_id: string;
  appliance_id: string;
  leak_event_id: string | null;
  kind: string;
  due_at: Date;
  status: string;
  rule_ref: string;
  ruleset_version_id: string;
};

function iso(value: Date | string | null): string | undefined {
  if (value === null) return undefined;
  return value instanceof Date ? value.toISOString() : value;
}

function eventFromRow(row: EventRow): LedgerEvent {
  return {
    id: row.id,
    event_type: row.event_type as LedgerEvent['event_type'],
    occurred_at: row.occurred_at.toISOString(),
    quantity_lbs: row.quantity_lbs === null ? undefined : Number(row.quantity_lbs),
    quantity_input: (row.quantity_input ?? undefined) as LedgerEvent['quantity_input'],
    payload: (row.payload ?? {}) as Record<string, unknown>,
    warnings: row.warnings ?? [],
    amends_event_id: row.amends_event_id ?? undefined,
    amendment_kind: (row.amendment_kind ?? undefined) as LedgerEvent['amendment_kind'],
  };
}

function applianceFromRow(row: ApplianceRow, revisions: ChargeRevisionRow[]): StoredAppliance {
  return {
    id: row.id,
    ownerOrgId: row.owner_org_id,
    siteId: row.site_id,
    uniqueDescription: row.unique_description,
    unique_description: row.unique_description,
    appliance_type: row.appliance_type as StoredAppliance['appliance_type'],
    subsector: row.subsector ?? undefined,
    refrigerant_code: row.refrigerant_code,
    refrigerant_gwp_ar4: row.gwp_ar4 === null ? undefined : Number(row.gwp_ar4),
    full_charge_lbs: Number(row.full_charge_lbs),
    full_charge_method: row.full_charge_method,
    leak_calc_method: row.leak_calc_method as StoredAppliance['leak_calc_method'],
    commissioned_on: iso(row.commissioned_on),
    status: row.status as StoredAppliance['status'],
    has_ald: row.has_ald,
    ald_in_service_on: iso(row.ald_in_service_on),
    charge_revisions: revisions.map((r) => ({
      full_charge_lbs: Number(r.full_charge_lbs),
      method: r.method,
      effective_at: r.effective_at.toISOString(),
    })),
    ocrChargeUnconfirmed: row.ocr_unconfirmed,
  };
}

function leakEventFromRow(row: LeakEventRow): StoredLeakEvent {
  const status = row.status as StoredLeakEvent['status'];
  return {
    id: row.id,
    ownerOrgId: row.owner_org_id,
    siteId: row.site_id,
    applianceId: row.appliance_id,
    trigger_event_id: row.trigger_event_id,
    exceeded_at: row.exceeded_at.toISOString(),
    leak_rate_pct: row.leak_rate_pct,
    calc_method: row.calc_method as StoredLeakEvent['calc_method'],
    threshold_pct: Number(row.threshold_pct),
    repair_window_days: row.repair_window_days,
    repair_due_at: row.repair_due_at.toISOString(),
    status,
    plan_due_on: iso(row.plan_due_on),
    plan_date: iso(row.plan_date),
    completion_due_on: iso(row.completion_due_on),
    relief_eligible_until: iso(row.relief_eligible_until),
    closed: status.startsWith('resolved_') || status === 'void',
  };
}

function deadlineFromRow(row: DeadlineRow): StoredDeadline {
  return {
    id: row.id,
    ownerOrgId: row.owner_org_id,
    siteId: row.site_id,
    applianceId: row.appliance_id,
    leak_event_id: row.leak_event_id ?? undefined,
    kind: row.kind as StoredDeadline['kind'],
    due_at: row.due_at.toISOString(),
    status: row.status as StoredDeadline['status'],
    rule_ref: row.rule_ref,
    rulesetSha256: row.ruleset_version_id,
  };
}

export class PostgresRepo implements Repo {
  private readonly sql: ReturnType<typeof postgres>;

  constructor(databaseUrl: string) {
    this.sql = postgres(databaseUrl, { max: 10 });
  }

  async close(): Promise<void> {
    await this.sql.end();
  }

  private async activeRulesetId(): Promise<string> {
    const rows = await this.sql<{ id: string }[]>`
      select id from regulatory_rulesets
      where status = 'active'
      order by effective_from desc
      limit 1
    `;
    return rows[0]?.id ?? randomUUID();
  }

  async getOrganization(orgId: string): Promise<Organization | undefined> {
    const rows = await this.sql<{
      id: string;
      kind: string;
      name: string;
      contact_name: string | null;
      contact_phone: string | null;
      contact_email: string | null;
    }[]>`
      select id, kind::text as kind, name, contact_name, contact_phone, contact_email
      from organizations where id = ${orgId}
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id,
      kind: row.kind as Organization['kind'],
      name: row.name,
      contactName: row.contact_name,
      contactPhone: row.contact_phone,
      contactEmail: row.contact_email,
    };
  }

  async getSite(siteId: string): Promise<Site | undefined> {
    const rows = await this.sql<Site[]>`
      select id, owner_org_id as "ownerOrgId", name, street, city, state, zip, timezone
      from sites where id = ${siteId}
    `;
    return rows[0];
  }

  async listSitesForOrg(orgId: string): Promise<Site[]> {
    return this.sql<Site[]>`
      select id, owner_org_id as "ownerOrgId", name, street, city, state, zip, timezone
      from sites where owner_org_id = ${orgId} and archived_at is null
      order by name
    `;
  }

  private async revisionsForAppliance(applianceId: string): Promise<ChargeRevisionRow[]> {
    return this.sql<ChargeRevisionRow[]>`
      select full_charge_lbs::text as "full_charge_lbs", method, effective_at
      from appliance_charge_revisions
      where appliance_id = ${applianceId}
      order by effective_at, seq
    `;
  }

  private async getApplianceRow(applianceId: string): Promise<StoredAppliance | undefined> {
    const rows = await this.sql<ApplianceRow[]>`
      select a.id, a.owner_org_id, a.site_id, a.unique_description,
             a.appliance_type::text as appliance_type, a.subsector,
             a.refrigerant_code, r.gwp_ar4::text as gwp_ar4,
             a.full_charge_lbs::text as full_charge_lbs, a.full_charge_method,
             a.leak_calc_method::text as leak_calc_method, a.commissioned_on,
             a.status::text as status, a.has_ald, a.ald_in_service_on,
             exists (
               select 1 from ocr_extractions o
               where o.appliance_id = a.id and o.confirmed_by is null
             ) as ocr_unconfirmed
      from appliances a
      join refrigerants r on r.code = a.refrigerant_code
      where a.id = ${applianceId}
    `;
    const row = rows[0];
    if (!row) return undefined;
    return applianceFromRow(row, await this.revisionsForAppliance(row.id));
  }

  async getAppliance(applianceId: string): Promise<StoredAppliance | undefined> {
    return this.getApplianceRow(applianceId);
  }

  async listAppliancesForSite(siteId: string): Promise<StoredAppliance[]> {
    const rows = await this.sql<ApplianceRow[]>`
      select a.id, a.owner_org_id, a.site_id, a.unique_description,
             a.appliance_type::text as appliance_type, a.subsector,
             a.refrigerant_code, r.gwp_ar4::text as gwp_ar4,
             a.full_charge_lbs::text as full_charge_lbs, a.full_charge_method,
             a.leak_calc_method::text as leak_calc_method, a.commissioned_on,
             a.status::text as status, a.has_ald, a.ald_in_service_on,
             exists (
               select 1 from ocr_extractions o
               where o.appliance_id = a.id and o.confirmed_by is null
             ) as ocr_unconfirmed
      from appliances a
      join refrigerants r on r.code = a.refrigerant_code
      where a.site_id = ${siteId} and a.archived_at is null
      order by a.unique_description
    `;
    const out: StoredAppliance[] = [];
    for (const row of rows) {
      out.push(applianceFromRow(row, await this.revisionsForAppliance(row.id)));
    }
    return out;
  }

  private mapEventRows(rows: EventRow[]): LedgerEvent[] {
    return rows.map(eventFromRow);
  }

  async listEventsForAppliance(applianceId: string): Promise<LedgerEvent[]> {
    const rows = await this.sql<EventRow[]>`
      select id, event_type::text as event_type, occurred_at,
             quantity_lbs::text as quantity_lbs, quantity_input, payload,
             warnings, amends_event_id, amendment_kind
      from service_events
      where appliance_id = ${applianceId}
      order by occurred_at, seq
    `;
    return this.mapEventRows(rows);
  }

  async listEventsForOrg(orgId: string): Promise<LedgerEvent[]> {
    const rows = await this.sql<EventRow[]>`
      select id, event_type::text as event_type, occurred_at,
             quantity_lbs::text as quantity_lbs, quantity_input, payload,
             warnings, amends_event_id, amendment_kind
      from service_events
      where owner_org_id = ${orgId}
      order by occurred_at, seq
    `;
    return this.mapEventRows(rows);
  }

  async eventExists(eventId: string): Promise<boolean> {
    const rows = await this.sql<{ ok: number }[]>`
      select 1 as ok from service_events where id = ${eventId} limit 1
    `;
    return rows.length > 0;
  }

  async appendEvent(event: LedgerEvent & {
    ownerOrgId: string;
    authoredOrgId: string;
    siteId: string;
    applianceId: string;
    recordedBy: string;
  }): Promise<void> {
    await this.sql`
      insert into service_events (
        id, owner_org_id, authored_org_id, site_id, appliance_id,
        event_type, occurred_at, recorded_by, quantity_lbs, quantity_input,
        payload, source, warnings, amends_event_id, amendment_kind, client_created_at
      ) values (
        ${event.id}, ${event.ownerOrgId}, ${event.authoredOrgId}, ${event.siteId},
        ${event.applianceId}, ${event.event_type}::service_event_type, ${event.occurred_at},
        ${event.recordedBy}, ${event.quantity_lbs ?? null},
        ${event.quantity_input ? this.sql.json(event.quantity_input) : null},
        ${this.sql.json(JSON.parse(JSON.stringify(event.payload)))}, 'manual', ${event.warnings},
        ${event.amends_event_id ?? null}, ${event.amendment_kind ?? null}, ${event.occurred_at}
      )
    `;
  }

  async insertAppliance(appliance: StoredAppliance, createdBy: string): Promise<void> {
    await this.sql`
      insert into appliances (
        id, owner_org_id, site_id, unique_description, appliance_type, subsector,
        refrigerant_code, full_charge_lbs, full_charge_method, leak_calc_method,
        commissioned_on, status, has_ald, ald_in_service_on,
        manufacturer, model, serial, location_note, asset_tag, created_by
      ) values (
        ${appliance.id}, ${appliance.ownerOrgId}, ${appliance.siteId},
        ${appliance.uniqueDescription}, ${appliance.appliance_type}::appliance_type,
        ${appliance.subsector ?? null}, ${appliance.refrigerant_code},
        ${appliance.full_charge_lbs}, ${appliance.full_charge_method},
        ${appliance.leak_calc_method}::leak_calc_method, ${appliance.commissioned_on ?? null},
        ${appliance.status}::appliance_status, ${appliance.has_ald},
        ${appliance.ald_in_service_on ?? null}, ${appliance.manufacturer ?? null},
        ${appliance.model ?? null}, ${appliance.serial ?? null},
        ${appliance.location_note ?? null}, ${appliance.asset_tag ?? null}, ${createdBy}
      )
    `;
  }

  async updateAppliance(
    applianceId: string,
    patch: Partial<StoredAppliance>,
    actorUserId: string,
  ): Promise<void> {
    const columnByField: Partial<Record<keyof StoredAppliance, string>> = {
      location_note: 'location_note',
      manufacturer: 'manufacturer',
      model: 'model',
      serial: 'serial',
      asset_tag: 'asset_tag',
    };
    const entries = Object.entries(patch).filter(
      ([field, value]) =>
        value !== undefined && typeof columnByField[field as keyof StoredAppliance] === 'string',
    );
    if (entries.length > 0) {
      const values: string[] = [];
      const assignments = entries.map(([field, value]) => {
        const column = columnByField[field as keyof StoredAppliance] as string;
        values.push(value as string);
        return `${column} = $${values.length}`;
      });
      values.push(applianceId);
      await this.sql.unsafe(
        `update appliances set ${assignments.join(', ')}, updated_at = now() where id = $${values.length}`,
        values,
      );
    }
    void actorUserId;
  }

  async insertChargeRevision(rev: {
    applianceId: string;
    fullChargeLbs: number;
    method: string;
    reason: string;
    effectiveAt: string;
    recordedBy: string;
  }): Promise<void> {
    await this.sql.begin(async (tx) => {
      const owner = await tx<{ owner_org_id: string }[]>`
        select owner_org_id from appliances where id = ${rev.applianceId}
      `;
      await tx`
        insert into appliance_charge_revisions (
          id, owner_org_id, appliance_id, full_charge_lbs, method, reason,
          effective_at, recorded_by
        ) values (
          ${randomUUID()}, ${owner[0]?.owner_org_id ?? null}, ${rev.applianceId},
          ${rev.fullChargeLbs}, ${rev.method}, ${rev.reason}, ${rev.effectiveAt},
          ${rev.recordedBy}
        )
      `;
      await tx`
        update appliances
        set full_charge_lbs = ${rev.fullChargeLbs},
            full_charge_method = ${rev.method},
            updated_at = now()
        where id = ${rev.applianceId}
      `;
    });
  }

  async listLeakEventsForOrg(orgId: string): Promise<StoredLeakEvent[]> {
    const rows = await this.sql<LeakEventRow[]>`
      select id, owner_org_id, site_id, appliance_id, trigger_event_id,
             exceeded_at, leak_rate_pct::text as leak_rate_pct,
             calc_method::text as calc_method, threshold_pct::text as threshold_pct,
             repair_window_days, repair_due_at, status::text as status,
             plan_due_on, plan_date, completion_due_on, relief_eligible_until, closed_at
      from leak_events
      where owner_org_id = ${orgId}
      order by exceeded_at, id
    `;
    return rows.map(leakEventFromRow);
  }

  async upsertLeakEvent(event: StoredLeakEvent): Promise<void> {
    const rulesetId = await this.activeRulesetId();
    await this.sql`
      insert into leak_events (
        id, owner_org_id, site_id, appliance_id, trigger_event_id,
        exceeded_at, leak_rate_pct, calc_method, threshold_pct, repair_window_days,
        repair_due_at, status, plan_due_on, plan_date, completion_due_on,
        relief_eligible_until, closed_at, ruleset_version_id
      ) values (
        ${event.id}, ${event.ownerOrgId}, ${event.siteId}, ${event.applianceId},
        ${event.trigger_event_id}, ${event.exceeded_at}, ${event.leak_rate_pct},
        ${event.calc_method}::leak_calc_method, ${event.threshold_pct},
        ${event.repair_window_days}, ${event.repair_due_at},
        ${event.status}::leak_event_status, ${event.plan_due_on ?? null},
        ${event.plan_date ?? null}, ${event.completion_due_on ?? null},
        ${event.relief_eligible_until ?? null},
        ${event.closed ? this.sql`now()` : null}, ${rulesetId}
      )
      on conflict (id) do update set
        status = excluded.status,
        repair_due_at = excluded.repair_due_at,
        plan_due_on = excluded.plan_due_on,
        plan_date = excluded.plan_date,
        completion_due_on = excluded.completion_due_on,
        relief_eligible_until = excluded.relief_eligible_until,
        closed_at = excluded.closed_at,
        version = leak_events.version + 1,
        updated_at = now()
    `;
  }

  async listDeadlinesForOrg(orgId: string): Promise<StoredDeadline[]> {
    const rows = await this.sql<DeadlineRow[]>`
      select id, owner_org_id, site_id, appliance_id, leak_event_id,
             kind::text as kind, due_at, status, rule_ref, ruleset_version_id
      from deadlines
      where owner_org_id = ${orgId}
      order by due_at, id
    `;
    return rows.map(deadlineFromRow);
  }

  async replaceDeadlines(
    applianceId: string,
    deadlines: Omit<StoredDeadline, 'id'>[],
  ): Promise<void> {
    const rulesetId = await this.activeRulesetId();
    await this.sql.begin(async (tx) => {
      await tx`
        update deadlines set status = 'superseded', updated_at = now()
        where appliance_id = ${applianceId} and status = 'open'
      `;
      for (const d of deadlines) {
        await tx`
          insert into deadlines (
            id, owner_org_id, site_id, appliance_id, leak_event_id, kind, due_at,
            status, rule_ref, ruleset_version_id
          ) values (
            ${randomUUID()}, ${d.ownerOrgId}, ${d.siteId}, ${d.applianceId},
            ${d.leak_event_id ?? null}, ${d.kind}::deadline_kind, ${d.due_at},
            ${d.status}, ${d.rule_ref}, ${rulesetId}
          )
        `;
      }
    });
  }

  async insertLeakTransition(transition: {
    leakEventId: string;
    fromStatus: string | null;
    toStatus: string;
    causedByEventId: string | null;
    ruleRef: string | null;
  }): Promise<void> {
    await this.sql`
      insert into leak_event_transitions (
        id, leak_event_id, from_status, to_status, caused_by_event_id, rule_ref
      ) values (
        ${randomUUID()}, ${transition.leakEventId},
        ${transition.fromStatus}::leak_event_status, ${transition.toStatus}::leak_event_status,
        ${transition.causedByEventId}, ${transition.ruleRef}
      )
    `;
  }

  async appendAudit(entry: {
    ownerOrgId: string | null;
    actorUserId: string | null;
    actorOrgId: string | null;
    action: string;
    entityType: string;
    entityId: string | null;
    details: unknown;
  }): Promise<void> {
    await this.sql`
      insert into audit_log (
        owner_org_id, actor_user_id, actor_org_id, action, entity_type, entity_id, details
      ) values (
        ${entry.ownerOrgId}, ${entry.actorUserId}, ${entry.actorOrgId},
        ${entry.action}, ${entry.entityType}, ${entry.entityId},
        ${entry.details === undefined ? null : this.sql.json(JSON.parse(JSON.stringify(entry.details)))}
      )
    `;
  }

  async getRulesetForDate(
    dateIso: string,
  ): Promise<{ rules: Ruleset; sha256: string; version: string } | undefined> {
    const rows = await this.sql<{
      rules: unknown;
      rules_sha256: string;
      version: string;
    }[]>`
      select rules, rules_sha256, version
      from regulatory_rulesets
      where status = 'active'
        and effective_from <= ${dateIso.slice(0, 10)}
        and (effective_to is null or effective_to >= ${dateIso.slice(0, 10)})
      order by effective_from desc
      limit 1
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      rules: row.rules as Ruleset,
      sha256: row.rules_sha256,
      version: row.version,
    };
  }

  async listRefrigerants(): Promise<{
    code: string;
    name: string;
    components: { code: string; pct: number }[] | null;
    gwpAr4: number | null;
  }[]> {
    const rows = await this.sql<{
      code: string;
      name: string;
      components: { code: string; pct: number }[] | null;
      gwp_ar4: string | null;
    }[]>`
      select code, name, components, gwp_ar4::text as gwp_ar4
      from refrigerants where active = true
      order by code
    `;
    return rows.map((row) => ({
      code: row.code,
      name: row.name,
      components: row.components ?? null,
      gwpAr4: row.gwp_ar4 === null ? null : Number(row.gwp_ar4),
    }));
  }

  async getRelationship(ownerOrgId: string, contractorOrgId: string): Promise<ServiceRelationship | undefined> {
    const rows = await this.sql<{
      id: string;
      ownerOrgId: string;
      contractorOrgId: string;
      status: string;
      scopeSiteIds: string[] | null;
      started_at: Date | null;
      ended_at: Date | null;
    }[]>`
      select id, owner_org_id as "ownerOrgId", contractor_org_id as "contractorOrgId",
             status::text as status, scope_site_ids as "scopeSiteIds",
             started_at, ended_at
      from service_relationships
      where owner_org_id = ${ownerOrgId} and contractor_org_id = ${contractorOrgId}
      order by created_at desc
      limit 1
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id,
      ownerOrgId: row.ownerOrgId,
      contractorOrgId: row.contractorOrgId,
      status: row.status as ServiceRelationship['status'],
      scopeSiteIds: row.scopeSiteIds,
      startedAt: row.started_at?.toISOString() ?? null,
      endedAt: row.ended_at?.toISOString() ?? null,
    };
  }

  async insertReport(report: ReportRecord): Promise<void> {
    await this.sql`
      insert into compliance_reports (
        id, owner_org_id, site_id, report_type, reporting_year, status, payload,
        payload_hash, export_file_id, hawk_submission, ruleset_version_id,
        created_by, approved_by, approved_at
      ) values (
        ${report.id}, ${report.ownerOrgId}, ${report.siteId},
        ${report.reportType}::report_type, ${report.reportingYear}, ${report.status},
        ${report.payload === null ? null : this.sql.json(JSON.parse(JSON.stringify(report.payload)))},
        ${report.payloadHash}, ${report.exportFileId},
        ${report.hawkSubmission === null || report.hawkSubmission === undefined
          ? null
          : this.sql.json(JSON.parse(JSON.stringify(report.hawkSubmission)))},
        ${await this.activeRulesetId()}, ${report.createdBy},
        ${report.approvedBy}, ${report.approvedAt}
      )
    `;
  }

  async getReport(reportId: string): Promise<ReportRecord | undefined> {
    const rows = await this.sql<{
      id: string;
      owner_org_id: string;
      site_id: string | null;
      report_type: string;
      reporting_year: number;
      status: string;
      payload: unknown;
      payload_hash: string | null;
      export_file_id: string | null;
      hawk_submission: unknown;
      ruleset_version_id: string;
      created_by: string;
      approved_by: string | null;
      approved_at: Date | null;
      created_at: Date;
    }[]>`
      select id, owner_org_id, site_id, report_type::text as report_type,
             reporting_year, status, payload, payload_hash, export_file_id,
             hawk_submission, ruleset_version_id, created_by, approved_by,
             approved_at, created_at
      from compliance_reports where id = ${reportId}
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id,
      ownerOrgId: row.owner_org_id,
      siteId: row.site_id,
      reportType: row.report_type as ReportRecord['reportType'],
      reportingYear: row.reporting_year,
      status: row.status as ReportRecord['status'],
      payload: row.payload ?? null,
      payloadHash: row.payload_hash,
      exportFileId: row.export_file_id,
      hawkSubmission: row.hawk_submission ?? null,
      rulesetSha256: row.ruleset_version_id,
      createdBy: row.created_by,
      approvedBy: row.approved_by,
      approvedAt: row.approved_at?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(),
    };
  }

  async listReportsForOrg(orgId: string): Promise<ReportRecord[]> {
    const rows = await this.sql<{ id: string }[]>`
      select id from compliance_reports where owner_org_id = ${orgId} order by created_at desc
    `;
    const out: ReportRecord[] = [];
    for (const row of rows) {
      const report = await this.getReport(row.id);
      if (report) out.push(report);
    }
    return out;
  }

  async updateReport(
    reportId: string,
    patch: Partial<Omit<ReportRecord, 'id' | 'ownerOrgId' | 'createdAt'>>,
  ): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    const push = (fragment: string, value?: unknown) => {
      if (value !== undefined) {
        values.push(value);
        sets.push(fragment.replace('$?', `$${values.length}`));
      }
    };
    push('status = $?', patch.status);
    if (patch.payload !== undefined) {
      values.push(JSON.stringify(patch.payload));
      sets.push(`payload = $${values.length}::jsonb`);
    }
    push('payload_hash = $?', patch.payloadHash);
    push('export_file_id = $?', patch.exportFileId);
    if (patch.hawkSubmission !== undefined) {
      values.push(JSON.stringify(patch.hawkSubmission));
      sets.push(`hawk_submission = $${values.length}::jsonb`);
    }
    push('approved_by = $?', patch.approvedBy);
    push('approved_at = $?', patch.approvedAt);
    if (sets.length === 0) return;
    values.push(reportId);
    await this.sql.unsafe(
      `update compliance_reports set ${sets.join(', ')}, updated_at = now() where id = $${values.length}`,
      values as never[],
    );
  }

  async insertRelationship(relationship: ServiceRelationship): Promise<void> {
    await this.sql`
      insert into service_relationships (
        id, owner_org_id, contractor_org_id, status, scope_site_ids, started_at, ended_at
      ) values (
        ${relationship.id}, ${relationship.ownerOrgId}, ${relationship.contractorOrgId},
        ${relationship.status}::relationship_status,
        ${relationship.scopeSiteIds === undefined ? null : relationship.scopeSiteIds},
        ${relationship.startedAt}, ${relationship.endedAt}
      )
    `;
  }

  async getRelationshipById(relationshipId: string): Promise<ServiceRelationship | undefined> {
    const rows = await this.sql<{
      id: string;
      ownerOrgId: string;
      contractorOrgId: string;
      status: string;
      scopeSiteIds: string[] | null;
      started_at: Date | null;
      ended_at: Date | null;
    }[]>`
      select id, owner_org_id as "ownerOrgId", contractor_org_id as "contractorOrgId",
             status::text as status, scope_site_ids as "scopeSiteIds",
             started_at, ended_at
      from service_relationships where id = ${relationshipId}
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id,
      ownerOrgId: row.ownerOrgId,
      contractorOrgId: row.contractorOrgId,
      status: row.status as ServiceRelationship['status'],
      scopeSiteIds: row.scopeSiteIds,
      startedAt: row.started_at?.toISOString() ?? null,
      endedAt: row.ended_at?.toISOString() ?? null,
    };
  }

  async updateRelationship(
    relationshipId: string,
    patch: Partial<Pick<ServiceRelationship, 'status' | 'scopeSiteIds' | 'startedAt' | 'endedAt'>>,
  ): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    const push = (fragment: string, value?: unknown) => {
      if (value !== undefined) {
        values.push(value);
        sets.push(fragment.replace('$?', `$${values.length}`));
      }
    };
    push('status = $?::relationship_status', patch.status);
    if (patch.scopeSiteIds !== undefined) {
      values.push(patch.scopeSiteIds);
      sets.push(`scope_site_ids = $${values.length}::uuid[]`);
    }
    push('started_at = $?', patch.startedAt);
    push('ended_at = $?', patch.endedAt);
    if (sets.length === 0) return;
    values.push(relationshipId);
    await this.sql.unsafe(
      `update service_relationships set ${sets.join(', ')} where id = $${values.length}`,
      values as never[],
    );
  }

  async insertFileRecord(record: FileRecord): Promise<void> {
    await this.sql`
      insert into files (
        id, owner_org_id, kind, storage_key, sha256, mime_type, size_bytes,
        status, captured_at, captured_by
      ) values (
        ${record.id}, ${record.ownerOrgId}, ${record.kind}, ${record.storageKey},
        ${record.sha256}, ${record.mimeType}, ${record.sizeBytes}, ${record.status},
        ${record.capturedAt}, ${record.capturedBy}
      )
    `;
  }

  private fileRecordFromRow(row: FileRow): FileRecord {
    return {
      id: row.id,
      ownerOrgId: row.owner_org_id,
      kind: row.kind as FileRecord['kind'],
      storageKey: row.storage_key,
      sha256: row.sha256,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
      status: row.status as FileRecord['status'],
      capturedAt: row.captured_at?.toISOString() ?? null,
      uploadedAt: row.uploaded_at?.toISOString() ?? null,
      capturedBy: row.captured_by,
    };
  }

  async getFileRecord(fileId: string): Promise<FileRecord | undefined> {
    const rows = await this.sql<FileRow[]>`
      select id, owner_org_id, kind, storage_key, sha256, mime_type, size_bytes,
             status, captured_at, uploaded_at, captured_by
      from files where id = ${fileId}
    `;
    const row = rows[0];
    return row ? this.fileRecordFromRow(row) : undefined;
  }

  async updateFileRecord(
    fileId: string,
    patch: Partial<Pick<FileRecord, 'status' | 'uploadedAt'>>,
  ): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.status !== undefined) {
      values.push(patch.status);
      sets.push(`status = $${values.length}`);
    }
    if (patch.uploadedAt !== undefined) {
      values.push(patch.uploadedAt);
      sets.push(`uploaded_at = $${values.length}`);
    }
    if (sets.length === 0) return;
    values.push(fileId);
    await this.sql.unsafe(`update files set ${sets.join(', ')} where id = $${values.length}`, values as never[]);
  }

  async listFileRecordsForOrg(orgId: string): Promise<FileRecord[]> {
    const rows = await this.sql<FileRow[]>`
      select id, owner_org_id, kind, storage_key, sha256, mime_type, size_bytes,
             status, captured_at, uploaded_at, captured_by
      from files where owner_org_id = ${orgId} order by created_at desc
    `;
    return rows.map((row) => this.fileRecordFromRow(row));
  }
}
