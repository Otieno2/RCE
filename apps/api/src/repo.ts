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
  ownerOrgId: string;
  contractorOrgId: string;
  status: 'invited' | 'active' | 'ended';
  scopeSiteIds: string[] | null;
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
