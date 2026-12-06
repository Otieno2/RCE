import type {
  ApplianceSnapshot,
  DeadlineSpec,
  LedgerEvent,
  LeakEventState,
  Ruleset,
} from '@rce/domain';
import type { AuthContext, Role } from './auth.js';

export type StoredLeakEvent = LeakEventState & {
  id: string;
  ownerOrgId: string;
  siteId: string;
  applianceId: string;
  closed: boolean;
};

export type StoredDeadline = DeadlineSpec & {
  id: string;
  ownerOrgId: string;
  siteId: string;
  applianceId: string;
  status: 'open' | 'satisfied' | 'waived' | 'superseded';
  rulesetSha256: string;
};

export type Organization = {
  id: string;
  kind: 'owner' | 'contractor' | 'both';
  name: string;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
};

export type Site = {
  id: string;
  ownerOrgId: string;
  name: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  timezone: string;
};

export type StoredAppliance = ApplianceSnapshot & {
  ownerOrgId: string;
  siteId: string;
  uniqueDescription: string;
  subsector?: string;
  ocrChargeUnconfirmed: boolean;
};

export type ServiceRelationship = {
  id: string;
  ownerOrgId: string;
  contractorOrgId: string;
  status: 'invited' | 'active' | 'ended';
  scopeSiteIds: string[] | null;
  startedAt: string | null;
  endedAt: string | null;
};

export type FileKind =
  | 'nameplate_photo'
  | 'repair_photo'
  | 'plan_document'
  | 'report_export'
  | 'report_attachment'
  | 'hawk_confirmation'
  | 'other';

export type FileRecord = {
  id: string;
  ownerOrgId: string;
  kind: FileKind;
  storageKey: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  status: 'pending_upload' | 'available' | 'quarantined';
  capturedAt: string | null;
  uploadedAt: string | null;
  capturedBy: string | null;
};

export type ReportRecord = {
  id: string;
  ownerOrgId: string;
  siteId: string | null;
  reportType: 'chronic_leak' | 'leak_repair_extension' | 'retrofit_retirement_extension' | 'relief_from_plan';
  reportingYear: number;
  status: 'draft' | 'needs_review' | 'approved' | 'exported' | 'submitted' | 'resubmit_needed' | 'void';
  payload: unknown | null;
  payloadHash: string | null;
  exportFileId: string | null;
  hawkSubmission: unknown | null;
  rulesetSha256: string;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
};

export interface Repo {
  getOrganization(orgId: string): Promise<Organization | undefined>;
  getSite(siteId: string): Promise<Site | undefined>;
  listSitesForOrg(orgId: string): Promise<Site[]>;
  getAppliance(applianceId: string): Promise<StoredAppliance | undefined>;
  listAppliancesForSite(siteId: string): Promise<StoredAppliance[]>;
  listEventsForAppliance(applianceId: string): Promise<LedgerEvent[]>;
  listEventsForOrg(orgId: string): Promise<LedgerEvent[]>;
  eventExists(eventId: string): Promise<boolean>;
  appendEvent(event: LedgerEvent & {
    ownerOrgId: string;
    authoredOrgId: string;
    siteId: string;
    applianceId: string;
    recordedBy: string;
  }): Promise<void>;
  insertAppliance(appliance: StoredAppliance, createdBy: string): Promise<void>;
  updateAppliance(applianceId: string, patch: Partial<StoredAppliance>, actorUserId: string): Promise<void>;
  insertChargeRevision(rev: {
    applianceId: string;
    fullChargeLbs: number;
    method: string;
    reason: string;
    effectiveAt: string;
    recordedBy: string;
  }): Promise<void>;
  listLeakEventsForOrg(orgId: string): Promise<StoredLeakEvent[]>;
  upsertLeakEvent(event: StoredLeakEvent): Promise<void>;
  listDeadlinesForOrg(orgId: string): Promise<StoredDeadline[]>;
  replaceDeadlines(applianceId: string, deadlines: Omit<StoredDeadline, 'id'>[]): Promise<void>;
  insertLeakTransition(transition: {
    leakEventId: string;
    fromStatus: string | null;
    toStatus: string;
    causedByEventId: string | null;
    ruleRef: string | null;
  }): Promise<void>;
  appendAudit(entry: {
    ownerOrgId: string | null;
    actorUserId: string | null;
    actorOrgId: string | null;
    action: string;
    entityType: string;
    entityId: string | null;
    details: unknown;
  }): Promise<void>;
  getRulesetForDate(dateIso: string): Promise<{ rules: Ruleset; sha256: string; version: string } | undefined>;
  listRefrigerants(): Promise<{ code: string; name: string; components: { code: string; pct: number }[] | null; gwpAr4: number | null }[]>;
  getRelationship(ownerOrgId: string, contractorOrgId: string): Promise<ServiceRelationship | undefined>;
  insertReport(report: ReportRecord): Promise<void>;
  getReport(reportId: string): Promise<ReportRecord | undefined>;
  listReportsForOrg(orgId: string): Promise<ReportRecord[]>;
  updateReport(reportId: string, patch: Partial<Omit<ReportRecord, 'id' | 'ownerOrgId' | 'createdAt'>>): Promise<void>;
  insertRelationship(relationship: ServiceRelationship): Promise<void>;
  getRelationshipById(relationshipId: string): Promise<ServiceRelationship | undefined>;
  updateRelationship(relationshipId: string, patch: Partial<Pick<ServiceRelationship, 'status' | 'scopeSiteIds' | 'startedAt' | 'endedAt'>>): Promise<void>;
  insertFileRecord(record: FileRecord): Promise<void>;
  getFileRecord(fileId: string): Promise<FileRecord | undefined>;
  updateFileRecord(fileId: string, patch: Partial<Pick<FileRecord, 'status' | 'uploadedAt'>>): Promise<void>
  listFileRecordsForOrg(orgId: string): Promise<FileRecord[]>;
}

export async function resolveWriteAccess(
  repo: Repo,
  ctx: AuthContext,
  siteId: string,
): Promise<'owner' | 'contractor' | 'denied'> {
  const site = await repo.getSite(siteId);
  if (!site) return 'denied';
  const role = ctx.memberships.find((m) => m.orgId === ctx.actingOrgId)?.role as Role | undefined;
  if (!role) return 'denied';
  if (ctx.actingOrgId === site.ownerOrgId) return 'owner';
  const rel = await repo.getRelationship(site.ownerOrgId, ctx.actingOrgId);
  if (rel?.status === 'active' && (rel.scopeSiteIds === null || rel.scopeSiteIds.includes(siteId))) {
    return 'contractor';
  }
  return 'denied';
}
