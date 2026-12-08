import { createHash, randomUUID } from 'node:crypto';
import type { ApplianceSnapshot, LedgerEvent, Ruleset } from '@rce/domain';
import {
  buildChronicLeakPayload,
  buildChronicLeakWorkbook,
  buildHandoffPack,
  hasBlockingIssues,
  validateChronicLeakPayload,
  type ChronicLeakPayload,
  type ChronicLeakValidateContext,
  type EvidenceRow,
  type RefrigerantInfo,
  type ValidationIssue,
} from '@rce/reports';
import { evaluateAppliance } from '@rce/rules';
import type { AuthContext } from './auth.js';
import { roleOf } from './auth.js';
import type { Repo, FileRecord, ReportRecord, Site, StoredAppliance } from './repo.js';
import { sha256Hex, type StorageAdapter } from './storage.js';

export class ReportError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function yearEnd(year: number): Date {
  return new Date(Date.UTC(year, 11, 31, 23, 59, 59));
}

function canonicalHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function loadSiteAppliances(
  repo: Repo,
  siteId: string,
): Promise<{ site: Site; appliances: StoredAppliance[] }> {
  const site = await repo.getSite(siteId);
  if (!site) throw new ReportError(404, 'not_found', 'site not found');
  return { site, appliances: await repo.listAppliancesForSite(siteId) };
}

function applianceIdByDescription(appliances: StoredAppliance[]): Map<string, string> {
  return new Map(appliances.map((a) => [a.uniqueDescription, a.id]));
}

async function buildValidationContext(
  repo: Repo,
  siteId: string,
  year: number,
  ruleset: Ruleset,
  appliances: StoredAppliance[],
  eventsByApplianceId: Map<string, LedgerEvent[]>,
): Promise<ChronicLeakValidateContext> {
  const asOf = yearEnd(year);
  const covered = new Set<string>();
  for (const appliance of appliances) {
    const determination = evaluateAppliance({
      appliance,
      events: eventsByApplianceId.get(appliance.id) ?? [],
      ruleset,
      asOf,
    });
    if (determination.coverage.covered) covered.add(appliance.id);
  }
  const ocrUnconfirmed = new Set<string>();
  for (const appliance of appliances) {
    const fresh = await repo.getAppliance(appliance.id);
    if (fresh?.ocrChargeUnconfirmed) ocrUnconfirmed.add(appliance.id);
  }
  return {
    coveredApplianceIds: covered,
    applianceIdByDescription: applianceIdByDescription(appliances),
    eventsByApplianceId,
    ocrUnconfirmedChargeApplianceIds: ocrUnconfirmed,
  };
}

export async function createChronicLeakDraft(
  repo: Repo,
  ctx: AuthContext,
  siteId: string,
  year: number,
): Promise<{ report: ReportRecord; issues: ValidationIssue[] }> {
  const role = roleOf(ctx);
  if (role !== 'owner_admin' && role !== 'contractor_admin') {
    throw new ReportError(403, 'forbidden', 'drafting reports requires an admin role');
  }
  const { site, appliances } = await loadSiteAppliances(repo, siteId);
  if (site.ownerOrgId !== ctx.actingOrgId) {
    const rel = await repo.getRelationship(site.ownerOrgId, ctx.actingOrgId);
    if (rel?.status !== 'active') {
      throw new ReportError(403, 'forbidden', 'no access to this site');
    }
  }

  const yearEndDate = yearEnd(year).toISOString().slice(0, 10);
  const active = await repo.getRulesetForDate(yearEndDate);
  if (!active) {
    throw new ReportError(409, 'no_ruleset', `no ruleset in force for ${year}`);
  }

  const eventsByApplianceId = new Map<string, LedgerEvent[]>();
  for (const appliance of appliances) {
    eventsByApplianceId.set(appliance.id, await repo.listEventsForAppliance(appliance.id));
  }

  const org = await repo.getOrganization(site.ownerOrgId);
  if (!org) throw new ReportError(409, 'no_org', 'owner organization not found');

  const refrigerants = await repo.listRefrigerants();
  const refrigerantLookup = (code: string): RefrigerantInfo | undefined => {
    const found = refrigerants.find((r) => r.code === code);
    return found ? { code: found.code, components: found.components } : undefined;
  };

  const payload = buildChronicLeakPayload({
    org: {
      name: org.name,
      contactName: org.contactName ?? '',
      contactPhone: org.contactPhone ?? '',
      contactEmail: org.contactEmail ?? '',
    },
    site: {
      name: site.name,
      street: site.street,
      city: site.city,
      state: site.state,
      zip: site.zip,
    },
    appliances,
    eventsByApplianceId,
    causeOfLossByApplianceId: new Map(),
    repairActionsByApplianceId: new Map(),
    refrigerantLookup,
    ruleset: active.rules,
    year,
  });
  const issues = validateChronicLeakPayload(
    payload,
    await buildValidationContext(repo, siteId, year, active.rules, appliances, eventsByApplianceId),
  );

  const report: ReportRecord = {
    id: randomUUID(),
    ownerOrgId: site.ownerOrgId,
    siteId,
    reportType: 'chronic_leak',
    reportingYear: year,
    status: 'draft',
    payload,
    payloadHash: null,
    exportFileId: null,
    hawkSubmission: null,
    rulesetSha256: active.sha256,
    createdBy: ctx.userId,
    approvedBy: null,
    approvedAt: null,
    createdAt: new Date().toISOString(),
  };
  await repo.insertReport(report);
  await repo.appendAudit({
    ownerOrgId: site.ownerOrgId,
    actorUserId: ctx.userId,
    actorOrgId: ctx.actingOrgId,
    action: 'report_draft_created',
    entityType: 'compliance_report',
    entityId: report.id,
    details: { report_type: 'chronic_leak', site_id: siteId, year, issues: issues.length },
  });
  return { report, issues };
}

export async function getReportWithIssues(
  repo: Repo,
  ctx: AuthContext,
  reportId: string,
): Promise<{ report: ReportRecord; issues: ValidationIssue[] }> {
  const report = await repo.getReport(reportId);
  if (!report) throw new ReportError(404, 'not_found', 'report not found');
  if (report.ownerOrgId !== ctx.actingOrgId) {
    const rel = await repo.getRelationship(report.ownerOrgId, ctx.actingOrgId);
    if (rel?.status !== 'active') throw new ReportError(403, 'forbidden', 'no access to this report');
  }
  if (report.reportType !== 'chronic_leak' || report.payload === null) {
    return { report, issues: [] };
  }
  if (!report.siteId) return { report, issues: [] };
  const yearEndDate = yearEnd(report.reportingYear).toISOString().slice(0, 10);
  const active = await repo.getRulesetForDate(yearEndDate);
  if (!active) return { report, issues: [] };
  const { appliances } = await loadSiteAppliances(repo, report.siteId);
  const eventsByApplianceId = new Map<string, LedgerEvent[]>();
  for (const appliance of appliances) {
    eventsByApplianceId.set(appliance.id, await repo.listEventsForAppliance(appliance.id));
  }
  const issues = validateChronicLeakPayload(
    report.payload as ChronicLeakPayload,
    await buildValidationContext(repo, report.siteId, report.reportingYear, active.rules, appliances, eventsByApplianceId),
  );
  return { report, issues };
}

export async function editReportNarratives(
  repo: Repo,
  ctx: AuthContext,
  reportId: string,
  narratives: { unique_description: string; cause_of_loss: string; repair_actions: string }[],
): Promise<{ report: ReportRecord; issues: ValidationIssue[] }> {
  const report = await repo.getReport(reportId);
  if (!report) throw new ReportError(404, 'not_found', 'report not found');
  if (report.ownerOrgId !== ctx.actingOrgId) {
    throw new ReportError(403, 'forbidden', 'only the owner organization can edit reports');
  }
  if (report.status !== 'draft' && report.status !== 'needs_review') {
    throw new ReportError(409, 'not_editable', `report in status ${report.status} cannot be edited`);
  }
  const payload = report.payload as ChronicLeakPayload;
  for (const narrative of narratives) {
    const appliance = payload.appliances.find((a) => a.uniqueDescription === narrative.unique_description);
    if (!appliance) {
      throw new ReportError(404, 'not_found', `appliance ${narrative.unique_description} not in payload`);
    }
    appliance.causeOfLoss = narrative.cause_of_loss;
    appliance.repairActions = narrative.repair_actions;
  }
  await repo.updateReport(reportId, { status: 'needs_review', payload });
  await repo.appendAudit({
    ownerOrgId: report.ownerOrgId,
    actorUserId: ctx.userId,
    actorOrgId: ctx.actingOrgId,
    action: 'report_narratives_edited',
    entityType: 'compliance_report',
    entityId: reportId,
    details: { appliances: narratives.map((n) => n.unique_description) },
  });
  return getReportWithIssues(repo, ctx, reportId);
}

export async function approveReport(
  repo: Repo,
  ctx: AuthContext,
  reportId: string,
): Promise<ReportRecord> {
  const role = roleOf(ctx);
  if (role !== 'owner_admin') {
    throw new ReportError(403, 'forbidden', 'only an owner_admin can approve reports');
  }
  const report = await repo.getReport(reportId);
  if (!report) throw new ReportError(404, 'not_found', 'report not found');
  if (report.ownerOrgId !== ctx.actingOrgId) {
    throw new ReportError(403, 'forbidden', 'approval is restricted to the owner organization');
  }
  if (report.status !== 'needs_review' && report.status !== 'draft') {
    throw new ReportError(409, 'not_approvable', `report in status ${report.status} cannot be approved`);
  }
  const { issues } = await getReportWithIssues(repo, ctx, reportId);
  if (hasBlockingIssues(issues)) {
    throw new ReportError(422, 'validation_blockers', 'report has blocking validation issues');
  }
  const approvedAt = new Date().toISOString();
  const updated: Partial<ReportRecord> = {
    status: 'approved',
    payloadHash: canonicalHash(report.payload),
    approvedBy: ctx.userId,
    approvedAt,
  };
  await repo.updateReport(reportId, updated);
  await repo.appendAudit({
    ownerOrgId: report.ownerOrgId,
    actorUserId: ctx.userId,
    actorOrgId: ctx.actingOrgId,
    action: 'report_approved',
    entityType: 'compliance_report',
    entityId: reportId,
    details: { payload_hash: updated.payloadHash },
  });
  return (await repo.getReport(reportId))!;
}

export async function exportReport(
  repo: Repo,
  ctx: AuthContext,
  reportId: string,
  storage: StorageAdapter,
): Promise<{ report: ReportRecord; fileId: string; fileName: string; sha256: string }> {
  const report = await repo.getReport(reportId);
  if (!report) throw new ReportError(404, 'not_found', 'report not found');
  if (report.ownerOrgId !== ctx.actingOrgId) {
    throw new ReportError(403, 'forbidden', 'no access to this report');
  }
  if (report.status !== 'approved') {
    throw new ReportError(409, 'not_exportable', 'only approved reports can be exported');
  }
  if (!report.payload) {
    throw new ReportError(409, 'no_payload', 'report has no payload to export');
  }

  const workbook = await buildChronicLeakWorkbook(report.payload as ChronicLeakPayload);
  const sha256 = sha256Hex(workbook);
  const fileId = randomUUID();
  const fileName = `chronic-leak-report-${report.reportingYear}-${reportId.slice(0, 8)}.xlsx`;
  const fileRecord: FileRecord = {
    id: fileId,
    ownerOrgId: report.ownerOrgId,
    kind: 'report_export',
    storageKey: `orgs/${report.ownerOrgId}/reports/${reportId}/${fileId}.xlsx`,
    sha256,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sizeBytes: workbook.length,
    status: 'available',
    capturedAt: null,
    uploadedAt: new Date().toISOString(),
    capturedBy: ctx.userId,
  };
  await repo.insertFileRecord(fileRecord);
  await storage.store(fileRecord, workbook);

  await repo.updateReport(reportId, { status: 'exported', exportFileId: fileId });
  await repo.appendAudit({
    ownerOrgId: report.ownerOrgId,
    actorUserId: ctx.userId,
    actorOrgId: ctx.actingOrgId,
    action: 'report_exported',
    entityType: 'compliance_report',
    entityId: reportId,
    details: { file_id: fileId, sha256 },
  });
  return {
    report: (await repo.getReport(reportId))!,
    fileId,
    fileName,
    sha256,
  };
}

/**
 * HAWK handoff pack (spec §8.4): regenerates the workbook from the approved
 * payload, packages it with the checklist PDF, copy sheet, evidence index,
 * and any attachments, and stores the ZIP as a downloadable file.
 */
export async function createHandoffPack(
  repo: Repo,
  ctx: AuthContext,
  reportId: string,
  storage: StorageAdapter,
): Promise<{ report: ReportRecord; fileId: string; fileName: string; sha256: string }> {
  const report = await repo.getReport(reportId);
  if (!report) throw new ReportError(404, 'not_found', 'report not found');
  if (report.ownerOrgId !== ctx.actingOrgId) {
    throw new ReportError(403, 'forbidden', 'no access to this report');
  }
  if (report.status !== 'approved' && report.status !== 'exported') {
    throw new ReportError(409, 'not_exportable', 'handoff packs are generated from approved or exported reports');
  }
  if (!report.payload) {
    throw new ReportError(409, 'no_payload', 'report has no payload to package');
  }
  const payload = report.payload as ChronicLeakPayload;

  const workbook = await buildChronicLeakWorkbook(payload);
  const evidence: EvidenceRow[] = [
    {
      entityType: 'compliance_report',
      entityId: reportId,
      sha256: report.payloadHash ?? canonicalHash(report.payload),
      detail: 'payload hash frozen at approval',
    },
  ];
  for (const appliance of payload.appliances) {
    const stored = await repo.getAppliance(appliance.uniqueDescription);
    if (!stored) continue;
    for (const event of await repo.listEventsForAppliance(stored.id)) {
      evidence.push({
        entityType: 'service_event',
        entityId: event.id,
        sha256: canonicalHash(event),
        detail: `${event.event_type} on ${event.occurred_at.slice(0, 10)} (appliance ${stored.unique_description ?? stored.id})`,
      });
    }
  }

  const pack = buildHandoffPack({
    payload,
    workbook,
    evidence,
    attachments: [],
    cdxOrganizationId: null,
  });

  const sha256 = sha256Hex(Buffer.from(pack.zip));
  const fileId = randomUUID();
  const fileName = `hawk-handoff-pack-${report.reportingYear}-${reportId.slice(0, 8)}.zip`;
  const fileRecord: FileRecord = {
    id: fileId,
    ownerOrgId: report.ownerOrgId,
    kind: 'report_attachment',
    storageKey: `orgs/${report.ownerOrgId}/reports/${reportId}/${fileId}.zip`,
    sha256,
    mimeType: 'application/zip',
    sizeBytes: pack.zip.length,
    status: 'available',
    capturedAt: null,
    uploadedAt: new Date().toISOString(),
    capturedBy: ctx.userId,
  };
  await repo.insertFileRecord(fileRecord);
  await storage.store(fileRecord, Buffer.from(pack.zip));
  await repo.appendAudit({
    ownerOrgId: report.ownerOrgId,
    actorUserId: ctx.userId,
    actorOrgId: ctx.actingOrgId,
    action: 'report_handoff_pack_created',
    entityType: 'compliance_report',
    entityId: reportId,
    details: { file_id: fileId, sha256, entries: pack.entries.length },
  });
  return { report: (await repo.getReport(reportId))!, fileId, fileName, sha256 };
}

export async function recordSubmission(
  repo: Repo,
  ctx: AuthContext,
  reportId: string,
  submission: {
    submission_id: string;
    submitted_by: string;
    submitted_at: string;
    confirmation_url?: string;
    confirmation_file_id?: string;
  },
): Promise<ReportRecord> {
  const report = await repo.getReport(reportId);
  if (!report) throw new ReportError(404, 'not_found', 'report not found');
  if (report.ownerOrgId !== ctx.actingOrgId) {
    throw new ReportError(403, 'forbidden', 'no access to this report');
  }
  if (report.status !== 'exported') {
    throw new ReportError(409, 'not_submittable', 'only exported reports can record a HAWK submission');
  }
  await repo.updateReport(reportId, { status: 'submitted', hawkSubmission: submission });
  await repo.appendAudit({
    ownerOrgId: report.ownerOrgId,
    actorUserId: ctx.userId,
    actorOrgId: ctx.actingOrgId,
    action: 'report_submission_recorded',
    entityType: 'compliance_report',
    entityId: reportId,
    details: { submission_id: submission.submission_id },
  });
  return (await repo.getReport(reportId))!;
}

/**
 * Records the optional HAWK confirmation download (§8.2: "an optional
 * confirmation download"): a file of kind hawk_confirmation (screenshot or
 * PDF from CDX Submission History) linked to the submitted report.
 */
export async function attachSubmissionConfirmation(
  repo: Repo,
  ctx: AuthContext,
  reportId: string,
  fileId: string,
): Promise<ReportRecord> {
  const report = await repo.getReport(reportId);
  if (!report) throw new ReportError(404, 'not_found', 'report not found');
  if (report.ownerOrgId !== ctx.actingOrgId) {
    throw new ReportError(403, 'forbidden', 'no access to this report');
  }
  if (report.status !== 'submitted') {
    throw new ReportError(409, 'not_submitted', 'confirmations attach to submitted reports');
  }
  const file = await repo.getFileRecord(fileId);
  if (!file || file.ownerOrgId !== report.ownerOrgId) {
    throw new ReportError(404, 'file_not_found', 'confirmation file not found');
  }
  if (file.kind !== 'hawk_confirmation') {
    throw new ReportError(422, 'wrong_file_kind', 'confirmation must be a hawk_confirmation file');
  }
  const submission = {
    ...((report.hawkSubmission as Record<string, unknown>) ?? {}),
    confirmation_file_id: fileId,
  };
  await repo.updateReport(reportId, { hawkSubmission: submission });
  await repo.appendAudit({
    ownerOrgId: report.ownerOrgId,
    actorUserId: ctx.userId,
    actorOrgId: ctx.actingOrgId,
    action: 'report_submission_confirmation_attached',
    entityType: 'compliance_report',
    entityId: reportId,
    details: { file_id: fileId },
  });
  return (await repo.getReport(reportId))!;
}

export async function markStaleReportsForEvent(
  repo: Repo,
  ownerOrgId: string,
  siteId: string,
  occurredAtIso: string,
): Promise<void> {
  const year = new Date(occurredAtIso).getUTCFullYear();
  for (const report of await repo.listReportsForOrg(ownerOrgId)) {
    if (
      report.siteId === siteId &&
      report.reportingYear === year &&
      (report.status === 'approved' || report.status === 'exported')
    ) {
      await repo.updateReport(report.id, {
        status: 'needs_review',
        approvedBy: null,
        approvedAt: null,
        payloadHash: null,
      });
      await repo.appendAudit({
        ownerOrgId,
        actorUserId: null,
        actorOrgId: null,
        action: 'report_marked_stale',
        entityType: 'compliance_report',
        entityId: report.id,
        details: { reason: 'ledger data changed after approval', year },
      });
    }
  }
}
