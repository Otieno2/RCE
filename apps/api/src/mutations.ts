import { z } from 'zod';
import type { LedgerEvent, Ruleset } from '@rce/domain';
import { mutationEnvelopeSchema } from '@rce/domain';
import type { AuthContext } from './auth.js';
import { roleOf } from './auth.js';
import { recomputeAppliance } from './evaluation.js';
import { resolveWriteAccess, type FileKind, type Repo } from './repo.js';

const BACKFILL_WINDOW_MS = 30 * 86_400_000;

const createAppliancePayload = z.object({
  appliance: z.object({
    id: z.string().uuid(),
    site_id: z.string().uuid(),
    unique_description: z.string().min(1),
    appliance_type: z.enum([
      'industrial_process_refrigeration',
      'commercial_refrigeration',
      'comfort_cooling',
      'refrigerated_transport',
      'other',
    ]),
    subsector: z.string().optional(),
    refrigerant_code: z.string().min(1),
    full_charge_lbs: z.number().positive(),
    full_charge_method: z.string().min(1),
    leak_calc_method: z.enum(['annualizing', 'rolling_average']),
    commissioned_on: z.string().optional(),
    manufacturer: z.string().optional(),
    model: z.string().optional(),
    serial: z.string().optional(),
  }),
});

const updateAppliancePayload = z.object({
  appliance_id: z.string().uuid(),
  patch: z.object({
    location_note: z.string().optional(),
    manufacturer: z.string().optional(),
    model: z.string().optional(),
    serial: z.string().optional(),
  }),
});

const createChargeRevisionPayload = z.object({
  appliance_id: z.string().uuid(),
  full_charge_lbs: z.number().positive(),
  method: z.string().min(1),
  reason: z.string().min(1),
  effective_at: z.string(),
});

const registerFilePayload = z.object({
  file: z.object({
    id: z.string().uuid(),
    kind: z.enum([
      'nameplate_photo',
      'repair_photo',
      'plan_document',
      'report_export',
      'report_attachment',
      'hawk_confirmation',
      'other',
    ]),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    mime_type: z.string().min(1),
    size_bytes: z.number().int().positive(),
    captured_at: z.string().optional(),
  }),
});

const createEventPayload = z.object({
  event: z.object({
    id: z.string().uuid(),
    appliance_id: z.string().uuid(),
    event_type: z.string(),
    occurred_at: z.string(),
    quantity_lbs: z.number().nonnegative().optional(),
    payload: z.record(z.unknown()).default({}),
  }),
});

export type MutationAck =
  | { result: 'accepted'; warnings: string[] }
  | { result: 'accepted_noop'; warnings: [] }
  | { result: 'rejected'; code: string; message: string };

function clockWarnings(occurredAtIso: string, now: Date): string[] {
  const warnings: string[] = [];
  const t = Date.parse(occurredAtIso);
  if (t > now.getTime() + 60_000) warnings.push('future_dated');
  if (t < now.getTime() - BACKFILL_WINDOW_MS) warnings.push('backfilled');
  return warnings;
}

export class MutationProcessor {
  constructor(
    private readonly repo: Repo,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async processBatch(
    ctx: AuthContext,
    mutations: unknown[],
  ): Promise<MutationAck[]> {
    const acks: MutationAck[] = [];
    for (const raw of mutations) {
      acks.push(await this.processOne(ctx, raw));
    }
    return acks;
  }

  private async processOne(ctx: AuthContext, raw: unknown): Promise<MutationAck> {
    const parsed = mutationEnvelopeSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        result: 'rejected',
        code: 'validation_failed',
        message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      };
    }
    const mutation = parsed.data;
    try {
      switch (mutation.type) {
        case 'create_event':
          return await this.createEvent(ctx, mutation.client_mutation_id, mutation.payload);
        case 'create_appliance':
          return await this.createAppliance(ctx, mutation.payload);
        case 'update_appliance':
          return await this.updateAppliance(ctx, mutation.payload);
        case 'create_charge_revision':
          return await this.createChargeRevision(ctx, mutation.payload);
        case 'register_file':
          return await this.registerFile(ctx, mutation.client_mutation_id, mutation.payload);
        default:
          return {
            result: 'rejected',
            code: 'unsupported_mutation_type',
            message: `Mutation type ${mutation.type} is not accepted by this server yet.`,
          };
      }
    } catch (err) {
      return {
        result: 'rejected',
        code: (err as { code?: string }).code ?? 'internal_error',
        message: (err as Error).message,
      };
    }
  }

  private async createEvent(
    ctx: AuthContext,
    clientMutationId: string,
    payload: unknown,
  ): Promise<MutationAck> {
    const parsed = createEventPayload.safeParse(payload);
    if (!parsed.success) {
      return { result: 'rejected', code: 'validation_failed', message: parsed.error.message };
    }
    const { event } = parsed.data;
    const appliance = await this.repo.getAppliance(event.appliance_id);
    if (!appliance) {
      return { result: 'rejected', code: 'not_found', message: 'appliance not found' };
    }

    const access = await resolveWriteAccess(this.repo, ctx, appliance.siteId);
    if (access === 'denied') {
      return { result: 'rejected', code: 'forbidden', message: 'no write access to this site' };
    }
    const role = roleOf(ctx);
    if (role === 'owner_viewer') {
      return { result: 'rejected', code: 'forbidden', message: 'read-only role' };
    }

    if (await this.repo.eventExists(event.id)) {
      return { result: 'accepted_noop', warnings: [] };
    }

    const warnings = clockWarnings(event.occurred_at, this.now());
    const ledgerEvent: LedgerEvent = {
      id: event.id,
      event_type: event.event_type as LedgerEvent['event_type'],
      occurred_at: event.occurred_at,
      quantity_lbs: event.quantity_lbs,
      payload: event.payload,
      warnings,
    };

    await this.repo.appendEvent({
      ...ledgerEvent,
      ownerOrgId: appliance.ownerOrgId,
      authoredOrgId: ctx.actingOrgId,
      siteId: appliance.siteId,
      applianceId: appliance.id,
      recordedBy: ctx.userId,
    });
    await this.repo.appendAudit({
      ownerOrgId: appliance.ownerOrgId,
      actorUserId: ctx.userId,
      actorOrgId: ctx.actingOrgId,
      action: 'event_created',
      entityType: 'service_event',
      entityId: event.id,
      details: { client_mutation_id: clientMutationId, event_type: event.event_type, warnings },
    });

    await this.recompute(ctx, appliance.id, event.id);
    return { result: 'accepted', warnings };
  }

  private async createAppliance(ctx: AuthContext, payload: unknown): Promise<MutationAck> {
    const parsed = createAppliancePayload.safeParse(payload);
    if (!parsed.success) {
      return { result: 'rejected', code: 'validation_failed', message: parsed.error.message };
    }
    const { appliance } = parsed.data;
    const access = await resolveWriteAccess(this.repo, ctx, appliance.site_id);
    if (access === 'denied') {
      return { result: 'rejected', code: 'forbidden', message: 'no write access to this site' };
    }
    const role = roleOf(ctx);
    if (!role || role === 'owner_viewer') {
      return { result: 'rejected', code: 'forbidden', message: 'read-only role' };
    }

    const site = await this.repo.getSite(appliance.site_id);
    if (!site) {
      return { result: 'rejected', code: 'not_found', message: 'site not found' };
    }
    if (site.ownerOrgId !== ctx.actingOrgId && access !== 'contractor') {
      return { result: 'rejected', code: 'forbidden', message: 'no write access to this site' };
    }

    const refrigerants = await this.repo.listRefrigerants();
    if (!refrigerants.some((r) => r.code === appliance.refrigerant_code)) {
      return { result: 'rejected', code: 'validation_failed', message: 'unknown refrigerant code' };
    }

    const existing = await this.repo.listAppliancesForSite(appliance.site_id);
    if (existing.some((a) => a.uniqueDescription === appliance.unique_description)) {
      return { result: 'rejected', code: 'duplicate', message: 'unique_description already used at this site' };
    }

    await this.repo.insertAppliance(
      {
        id: appliance.id,
        ownerOrgId: site.ownerOrgId,
        siteId: appliance.site_id,
        uniqueDescription: appliance.unique_description,
        unique_description: appliance.unique_description,
        appliance_type: appliance.appliance_type,
        subsector: appliance.subsector,
        refrigerant_code: appliance.refrigerant_code,
        full_charge_lbs: appliance.full_charge_lbs,
        full_charge_method: appliance.full_charge_method,
        leak_calc_method: appliance.leak_calc_method,
        commissioned_on: appliance.commissioned_on,
        manufacturer: appliance.manufacturer,
        model: appliance.model,
        serial: appliance.serial,
        status: 'active',
        has_ald: false,
        charge_revisions: [],
        ocrChargeUnconfirmed: false,
      },
      ctx.userId,
    );
    await this.repo.appendAudit({
      ownerOrgId: site.ownerOrgId,
      actorUserId: ctx.userId,
      actorOrgId: ctx.actingOrgId,
      action: 'appliance_created',
      entityType: 'appliance',
      entityId: appliance.id,
      details: { unique_description: appliance.unique_description },
    });
    return { result: 'accepted', warnings: [] };
  }

  private async updateAppliance(ctx: AuthContext, payload: unknown): Promise<MutationAck> {
    const parsed = updateAppliancePayload.safeParse(payload);
    if (!parsed.success) {
      return { result: 'rejected', code: 'validation_failed', message: parsed.error.message };
    }
    const appliance = await this.repo.getAppliance(parsed.data.appliance_id);
    if (!appliance) {
      return { result: 'rejected', code: 'not_found', message: 'appliance not found' };
    }
    const access = await resolveWriteAccess(this.repo, ctx, appliance.siteId);
    if (access !== 'owner') {
      return {
        result: 'rejected',
        code: 'forbidden',
        message: 'descriptive updates are owner-only; use a charge revision for charge changes',
      };
    }
    const role = roleOf(ctx);
    if (role !== 'owner_admin') {
      return { result: 'rejected', code: 'forbidden', message: 'owner_admin required' };
    }
    await this.repo.updateAppliance(appliance.id, parsed.data.patch, ctx.userId);
    await this.repo.appendAudit({
      ownerOrgId: appliance.ownerOrgId,
      actorUserId: ctx.userId,
      actorOrgId: ctx.actingOrgId,
      action: 'appliance_updated',
      entityType: 'appliance',
      entityId: appliance.id,
      details: { patch: parsed.data.patch },
    });
    return { result: 'accepted', warnings: [] };
  }

  private async createChargeRevision(ctx: AuthContext, payload: unknown): Promise<MutationAck> {
    const parsed = createChargeRevisionPayload.safeParse(payload);
    if (!parsed.success) {
      return { result: 'rejected', code: 'validation_failed', message: parsed.error.message };
    }
    const rev = parsed.data;
    const appliance = await this.repo.getAppliance(rev.appliance_id);
    if (!appliance) {
      return { result: 'rejected', code: 'not_found', message: 'appliance not found' };
    }
    const access = await resolveWriteAccess(this.repo, ctx, appliance.siteId);
    if (access === 'denied') {
      return { result: 'rejected', code: 'forbidden', message: 'no write access to this site' };
    }
    const role = roleOf(ctx);
    if (role === 'owner_viewer' || role === 'technician') {
      return { result: 'rejected', code: 'forbidden', message: 'charge revisions require an admin role' };
    }
    await this.repo.insertChargeRevision({
      applianceId: appliance.id,
      fullChargeLbs: rev.full_charge_lbs,
      method: rev.method,
      reason: rev.reason,
      effectiveAt: rev.effective_at,
      recordedBy: ctx.userId,
    });
    await this.repo.appendAudit({
      ownerOrgId: appliance.ownerOrgId,
      actorUserId: ctx.userId,
      actorOrgId: ctx.actingOrgId,
      action: 'charge_revision_created',
      entityType: 'appliance_charge_revision',
      entityId: appliance.id,
      details: { full_charge_lbs: rev.full_charge_lbs, method: rev.method, reason: rev.reason },
    });
    await this.recompute(ctx, appliance.id, null);
    return { result: 'accepted', warnings: ['appliance_flagged_for_review'] };
  }

  private async registerFile(
    ctx: AuthContext,
    clientMutationId: string,
    payload: unknown,
  ): Promise<MutationAck> {
    const parsed = registerFilePayload.safeParse(payload);
    if (!parsed.success) {
      return { result: 'rejected', code: 'validation_failed', message: parsed.error.message };
    }
    const file = parsed.data.file;
    if (await this.repo.getFileRecord(file.id)) {
      return { result: 'accepted_noop', warnings: [] };
    }
    await this.repo.insertFileRecord({
      id: file.id,
      ownerOrgId: ctx.actingOrgId,
      kind: file.kind as FileKind,
      storageKey: `orgs/${ctx.actingOrgId}/${file.id}`,
      sha256: file.sha256,
      mimeType: file.mime_type,
      sizeBytes: file.size_bytes,
      status: 'pending_upload',
      capturedAt: file.captured_at ?? null,
      uploadedAt: null,
      capturedBy: ctx.userId,
    });
    await this.repo.appendAudit({
      ownerOrgId: ctx.actingOrgId,
      actorUserId: ctx.userId,
      actorOrgId: ctx.actingOrgId,
      action: 'file_registered',
      entityType: 'file',
      entityId: file.id,
      details: { client_mutation_id: clientMutationId, kind: file.kind, sha256: file.sha256 },
    });
    return { result: 'accepted', warnings: [] };
  }

  private async recompute(ctx: AuthContext, applianceId: string, causedByEventId: string | null): Promise<void> {
    const appliance = await this.repo.getAppliance(applianceId);
    if (!appliance) return;
    const active = await this.repo.getRulesetForDate(this.now().toISOString());
    if (!active) return;
    await recomputeAppliance(this.repo, appliance, active.rules, active.sha256, causedByEventId, this.now());
    void ctx;
  }
}
