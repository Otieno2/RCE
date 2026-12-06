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

export class InMemoryRepo implements Repo {
  organizations = new Map<string, Organization>();
  sites = new Map<string, Site>();
  appliances = new Map<string, StoredAppliance>();
  events: (LedgerEvent & {
    ownerOrgId: string;
    authoredOrgId: string;
    siteId: string;
    applianceId: string;
    recordedBy: string;
  })[] = [];
  chargeRevisions: {
    applianceId: string;
    fullChargeLbs: number;
    method: string;
    reason: string;
    effectiveAt: string;
    recordedBy: string;
  }[] = [];
  leakEvents = new Map<string, StoredLeakEvent>();
  deadlines = new Map<string, StoredDeadline>();
  transitions: {
    leakEventId: string;
    fromStatus: string | null;
    toStatus: string;
    causedByEventId: string | null;
    ruleRef: string | null;
  }[] = [];
  audit: {
    ownerOrgId: string | null;
    actorUserId: string | null;
    actorOrgId: string | null;
    action: string;
    entityType: string;
    entityId: string | null;
    details: unknown;
  }[] = [];
  ruleset: { rules: Ruleset; sha256: string; version: string } | undefined;
  refrigerants: { code: string; name: string; components: { code: string; pct: number }[] | null; gwpAr4: number | null }[] = [];
  relationships = new Map<string, ServiceRelationship>();
  reports = new Map<string, ReportRecord>();
  files = new Map<string, FileRecord>();
  private deadlineSeq = 0;

  async getOrganization(orgId: string): Promise<Organization | undefined> {
    return this.organizations.get(orgId);
  }

  async getSite(siteId: string): Promise<Site | undefined> {
    return this.sites.get(siteId);
  }

  async listSitesForOrg(orgId: string): Promise<Site[]> {
    return [...this.sites.values()].filter((s) => s.ownerOrgId === orgId);
  }

  async getAppliance(applianceId: string): Promise<StoredAppliance | undefined> {
    const a = this.appliances.get(applianceId);
    if (!a) return a;
    return this.withRevisions(a);
  }

  async listAppliancesForSite(siteId: string): Promise<StoredAppliance[]> {
    const out: StoredAppliance[] = [];
    for (const a of this.appliances.values()) {
      if (a.siteId !== siteId) continue;
      const resolved = await this.getAppliance(a.id);
      if (resolved) out.push(resolved);
    }
    return out;
  }

  private withRevisions(a: StoredAppliance): StoredAppliance {
    const revs = this.chargeRevisions
      .filter((r) => r.applianceId === a.id)
      .map((r) => ({
        full_charge_lbs: r.fullChargeLbs,
        method: r.method,
        effective_at: r.effectiveAt,
      }));
    return { ...a, charge_revisions: [...a.charge_revisions, ...revs] };
  }

  async listEventsForAppliance(applianceId: string): Promise<LedgerEvent[]> {
    return this.events.filter((e) => e.applianceId === applianceId);
  }

  async listEventsForOrg(orgId: string): Promise<LedgerEvent[]> {
    return this.events.filter((e) => e.ownerOrgId === orgId);
  }

  async eventExists(eventId: string): Promise<boolean> {
    return this.events.some((e) => e.id === eventId);
  }

  async appendEvent(event: (typeof this.events)[number]): Promise<void> {
    this.events.push(event);
  }

  async insertAppliance(appliance: StoredAppliance, createdBy: string): Promise<void> {
    this.appliances.set(appliance.id, { ...appliance });
    void createdBy;
  }

  async updateAppliance(applianceId: string, patch: Partial<StoredAppliance>, actorUserId?: string): Promise<void> {
    const a = this.appliances.get(applianceId);
    if (a) this.appliances.set(applianceId, { ...a, ...patch });
  }

  async insertChargeRevision(rev: (typeof this.chargeRevisions)[number]): Promise<void> {
    this.chargeRevisions.push(rev);
    const a = this.appliances.get(rev.applianceId);
    if (a) {
      a.full_charge_lbs = rev.fullChargeLbs;
      a.full_charge_method = rev.method;
    }
  }

  async listLeakEventsForOrg(orgId: string): Promise<StoredLeakEvent[]> {
    return [...this.leakEvents.values()].filter((e) => e.ownerOrgId === orgId);
  }

  async upsertLeakEvent(event: StoredLeakEvent): Promise<void> {
    this.leakEvents.set(event.id, { ...event });
  }

  async listDeadlinesForOrg(orgId: string): Promise<StoredDeadline[]> {
    return [...this.deadlines.values()].filter((d) => d.ownerOrgId === orgId);
  }

  async replaceDeadlines(applianceId: string, deadlines: Omit<StoredDeadline, 'id'>[]): Promise<void> {
    for (const d of this.deadlines.values()) {
      if (d.applianceId === applianceId && d.status === 'open') d.status = 'superseded';
    }
    for (const d of deadlines) {
      this.deadlines.set(`${applianceId}:${d.kind}:${d.due_at}`, { ...d, id: `dl-${++this.deadlineSeq}` });
    }
  }

  async insertLeakTransition(transition: (typeof this.transitions)[number]): Promise<void> {
    this.transitions.push(transition);
  }

  async appendAudit(entry: (typeof this.audit)[number]): Promise<void> {
    this.audit.push(entry);
  }

  async getRulesetForDate(): Promise<{ rules: Ruleset; sha256: string; version: string } | undefined> {
    return this.ruleset;
  }

  async listRefrigerants() {
    return this.refrigerants;
  }

  async getRelationship(ownerOrgId: string, contractorOrgId: string): Promise<ServiceRelationship | undefined> {
    return this.relationships.get(`${ownerOrgId}:${contractorOrgId}`);
  }

  async insertReport(report: ReportRecord): Promise<void> {
    this.reports.set(report.id, { ...report });
  }

  async getReport(reportId: string): Promise<ReportRecord | undefined> {
    return this.reports.get(reportId);
  }

  async listReportsForOrg(orgId: string): Promise<ReportRecord[]> {
    return [...this.reports.values()].filter((r) => r.ownerOrgId === orgId);
  }

  async updateReport(
    reportId: string,
    patch: Partial<Omit<ReportRecord, 'id' | 'ownerOrgId' | 'createdAt'>>,
  ): Promise<void> {
    const report = this.reports.get(reportId);
    if (report) this.reports.set(reportId, { ...report, ...patch });
  }

  async insertRelationship(relationship: ServiceRelationship): Promise<void> {
    this.relationships.set(
      `${relationship.ownerOrgId}:${relationship.contractorOrgId}`,
      { ...relationship },
    );
  }

  async getRelationshipById(relationshipId: string): Promise<ServiceRelationship | undefined> {
    return [...this.relationships.values()].find((r) => r.id === relationshipId);
  }

  async updateRelationship(
    relationshipId: string,
    patch: Partial<Pick<ServiceRelationship, 'status' | 'scopeSiteIds' | 'startedAt' | 'endedAt'>>,
  ): Promise<void> {
    const rel = await this.getRelationshipById(relationshipId);
    if (rel) this.relationships.set(`${rel.ownerOrgId}:${rel.contractorOrgId}`, { ...rel, ...patch });
  }

  async insertFileRecord(record: FileRecord): Promise<void> {
    this.files.set(record.id, { ...record });
  }

  async getFileRecord(fileId: string): Promise<FileRecord | undefined> {
    return this.files.get(fileId);
  }

  async updateFileRecord(
    fileId: string,
    patch: Partial<Pick<FileRecord, 'status' | 'uploadedAt'>>,
  ): Promise<void> {
    const file = this.files.get(fileId);
    if (file) this.files.set(fileId, { ...file, ...patch });
  }

  async listFileRecordsForOrg(orgId: string): Promise<FileRecord[]> {
    return [...this.files.values()].filter((f) => f.ownerOrgId === orgId);
  }
}
