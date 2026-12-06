import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AuthContext, TokenVerifier } from './auth.js';
import { roleOf, UnauthorizedError } from './auth.js';
import { auditCsv } from './auditCsv.js';
import { MutationProcessor } from './mutations.js';
import {
  approveReport,
  createChronicLeakDraft,
  editReportNarratives,
  exportReport,
  getReportWithIssues,
  recordSubmission,
  ReportError,
} from './reportsService.js';
import { resolveWriteAccess, type Repo } from './repo.js';

export function buildApp(
  fastify: FastifyInstance,
  repo: Repo,
  verifyToken: TokenVerifier,
): void {
  const processor = new MutationProcessor(repo);

  fastify.addHook('onRequest', async (request) => {
    if (request.url === '/healthz') return;
    let ctx: AuthContext;
    try {
      ctx = verifyToken(request.headers.authorization);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        throw Object.assign(new Error(err.message), { statusCode: 401 });
      }
      throw err;
    }
    (request as unknown as { auth: AuthContext }).auth = ctx;
  });

  function auth(request: { headers: Record<string, unknown> }): AuthContext {
    return (request as unknown as { auth: AuthContext }).auth;
  }

  function reportError(err: unknown) {
    if (err instanceof ReportError) {
      return Object.assign(new Error(err.message), { statusCode: err.statusCode, code: err.code });
    }
    return err;
  }

  fastify.get('/healthz', async () => ({ ok: true }));

  fastify.post('/v1/mutations', async (request, reply) => {
    const body = request.body as { mutations?: unknown[] } | null;
    if (!body || !Array.isArray(body.mutations)) {
      return reply.status(400).send({ error: 'body must be { mutations: [...] }' });
    }
    const acks = await processor.processBatch(auth(request), body.mutations);
    return { acks };
  });

  fastify.get('/v1/sites', async (request) => {
    const ctx = auth(request);
    return { sites: await repo.listSitesForOrg(ctx.actingOrgId) };
  });

  fastify.get('/v1/sites/:id/appliances', async (request, reply) => {
    const ctx = auth(request);
    const { id } = request.params as { id: string };
    const site = await repo.getSite(id);
    if (!site) return reply.status(404).send({ error: 'site not found' });
    if (site.ownerOrgId !== ctx.actingOrgId) {
      const rel = await repo.getRelationship(site.ownerOrgId, ctx.actingOrgId);
      const scoped =
        rel?.status === 'active' && (rel.scopeSiteIds === null || rel.scopeSiteIds.includes(id));
      if (!scoped) return reply.status(403).send({ error: 'forbidden' });
    }
    return { appliances: await repo.listAppliancesForSite(id) };
  });

  fastify.get('/v1/appliances/:id/timeline', async (request, reply) => {
    const ctx = auth(request);
    const { id } = request.params as { id: string };
    const appliance = await repo.getAppliance(id);
    if (!appliance) return reply.status(404).send({ error: 'appliance not found' });
    if ((await resolveWriteAccess(repo, ctx, appliance.siteId)) === 'denied') {
      return reply.status(403).send({ error: 'forbidden' });
    }
    const events = await repo.listEventsForAppliance(id);
    return {
      appliance: {
        id: appliance.id,
        unique_description: appliance.uniqueDescription,
        appliance_type: appliance.appliance_type,
        refrigerant_code: appliance.refrigerant_code,
        full_charge_lbs: appliance.full_charge_lbs,
      },
      events,
      leakEvents: (await repo.listLeakEventsForOrg(appliance.ownerOrgId)).filter(
        (e) => e.applianceId === id,
      ),
      deadlines: (await repo.listDeadlinesForOrg(appliance.ownerOrgId)).filter(
        (d) => d.applianceId === id,
      ),
    };
  });

  fastify.get('/v1/leak-events', async (request) => {
    const ctx = auth(request);
    const query = request.query as { status?: string; site?: string; appliance?: string };
    let events = await repo.listLeakEventsForOrg(ctx.actingOrgId);
    if (query.status) events = events.filter((e) => e.status === query.status);
    if (query.site) events = events.filter((e) => e.siteId === query.site);
    if (query.appliance) events = events.filter((e) => e.applianceId === query.appliance);
    return { leakEvents: events };
  });

  fastify.get('/v1/deadlines', async (request) => {
    const ctx = auth(request);
    const query = request.query as { due_before?: string; kind?: string; site?: string };
    const dueBefore = query.due_before;
    let deadlines = await repo.listDeadlinesForOrg(ctx.actingOrgId);
    if (dueBefore) deadlines = deadlines.filter((d) => d.due_at <= dueBefore);
    if (query.kind) deadlines = deadlines.filter((d) => d.kind === query.kind);
    if (query.site) deadlines = deadlines.filter((d) => d.siteId === query.site);
    return { deadlines };
  });

  fastify.get('/v1/rulesets/active', async () => {
    const active = await repo.getRulesetForDate(new Date().toISOString());
    if (!active) return { ruleset: null };
    return {
      ruleset: { version: active.version, sha256: active.sha256, rules: active.rules },
      min_app_version: '0.1.0',
    };
  });

  fastify.post('/v1/reports', async (request, reply) => {
    const ctx = auth(request);
    const body = request.body as { site_id?: string; report_type?: string; year?: number } | null;
    if (!body?.site_id || body.report_type !== 'chronic_leak' || !body.year) {
      return reply.status(400).send({
        error: 'body must be { site_id, report_type: "chronic_leak", year }',
      });
    }
    try {
      const { report, issues } = await createChronicLeakDraft(repo, ctx, body.site_id, body.year);
      return reply.status(201).send({ report, issues });
    } catch (err) {
      throw reportError(err);
    }
  });

  fastify.get('/v1/reports/:id', async (request, reply) => {
    const ctx = auth(request);
    const { id } = request.params as { id: string };
    try {
      return await getReportWithIssues(repo, ctx, id);
    } catch (err) {
      throw reportError(err);
    }
  });

  fastify.post('/v1/reports/:id/validate', async (request, reply) => {
    const ctx = auth(request);
    const { id } = request.params as { id: string };
    try {
      return await getReportWithIssues(repo, ctx, id);
    } catch (err) {
      throw reportError(err);
    }
  });

  fastify.post('/v1/reports/:id/edit', async (request, reply) => {
    const ctx = auth(request);
    const { id } = request.params as { id: string };
    const body = request.body as {
      narratives?: { unique_description: string; cause_of_loss: string; repair_actions: string }[];
    } | null;
    if (!body?.narratives || !Array.isArray(body.narratives)) {
      return reply.status(400).send({ error: 'body must be { narratives: [...] }' });
    }
    try {
      return await editReportNarratives(repo, ctx, id, body.narratives);
    } catch (err) {
      throw reportError(err);
    }
  });

  fastify.post('/v1/reports/:id/approve', async (request, reply) => {
    const ctx = auth(request);
    const { id } = request.params as { id: string };
    try {
      return { report: await approveReport(repo, ctx, id) };
    } catch (err) {
      throw reportError(err);
    }
  });

  fastify.post('/v1/reports/:id/export', async (request, reply) => {
    const ctx = auth(request);
    const { id } = request.params as { id: string };
    try {
      const report = await exportReport(repo, ctx, id);
      return {
        report,
        queued: true,
        note: 'Handoff pack generation is pending ADR-0002 (EPA workbook template).',
      };
    } catch (err) {
      throw reportError(err);
    }
  });

  fastify.post('/v1/reports/:id/submission', async (request, reply) => {
    const ctx = auth(request);
    const { id } = request.params as { id: string };
    const body = request.body as {
      submission_id?: string;
      submitted_by?: string;
      submitted_at?: string;
      confirmation_url?: string;
    } | null;
    if (!body?.submission_id || !body.submitted_by || !body.submitted_at) {
      return reply
        .status(400)
        .send({ error: 'body must be { submission_id, submitted_by, submitted_at, confirmation_url? }' });
    }
    try {
      return {
        report: await recordSubmission(repo, ctx, id, {
          submission_id: body.submission_id,
          submitted_by: body.submitted_by,
          submitted_at: body.submitted_at,
          ...(body.confirmation_url ? { confirmation_url: body.confirmation_url } : {}),
        }),
      };
    } catch (err) {
      throw reportError(err);
    }
  });

  fastify.post('/v1/relationships/invite', async (request, reply) => {
    const ctx = auth(request);
    const role = roleOf(ctx);
    if (role !== 'owner_admin') {
      return reply.status(403).send({ error: 'only an owner_admin can invite contractors' });
    }
    const body = request.body as { contractor_org_id?: string; scope_site_ids?: string[] } | null;
    if (!body?.contractor_org_id) {
      return reply.status(400).send({ error: 'body must be { contractor_org_id, scope_site_ids? }' });
    }
    const contractor = await repo.getOrganization(body.contractor_org_id);
    if (!contractor) return reply.status(404).send({ error: 'contractor organization not found' });
    if (body.contractor_org_id === ctx.actingOrgId) {
      return reply.status(400).send({ error: 'cannot invite your own organization' });
    }
    const relationship = {
      id: randomUUID(),
      ownerOrgId: ctx.actingOrgId,
      contractorOrgId: body.contractor_org_id,
      status: 'invited' as const,
      scopeSiteIds: body.scope_site_ids ?? null,
      startedAt: null,
      endedAt: null,
    };
    await repo.insertRelationship(relationship);
    await repo.appendAudit({
      ownerOrgId: ctx.actingOrgId,
      actorUserId: ctx.userId,
      actorOrgId: ctx.actingOrgId,
      action: 'relationship_invited',
      entityType: 'service_relationship',
      entityId: relationship.id,
      details: { contractor_org_id: body.contractor_org_id, scope_site_ids: body.scope_site_ids ?? null },
    });
    return reply.status(201).send({ relationship });
  });

  fastify.post('/v1/relationships/:id/accept', async (request, reply) => {
    const ctx = auth(request);
    const role = roleOf(ctx);
    if (role !== 'contractor_admin') {
      return reply.status(403).send({ error: 'only a contractor_admin can accept an invitation' });
    }
    const { id } = request.params as { id: string };
    const rel = await repo.getRelationshipById(id);
    if (!rel) return reply.status(404).send({ error: 'relationship not found' });
    if (rel.contractorOrgId !== ctx.actingOrgId) {
      return reply.status(403).send({ error: 'not this contractor\'s invitation' });
    }
    if (rel.status !== 'invited') {
      return reply.status(409).send({ error: `relationship is ${rel.status}` });
    }
    await repo.updateRelationship(id, {
      status: 'active',
      startedAt: new Date().toISOString(),
    });
    await repo.appendAudit({
      ownerOrgId: rel.ownerOrgId,
      actorUserId: ctx.userId,
      actorOrgId: ctx.actingOrgId,
      action: 'relationship_accepted',
      entityType: 'service_relationship',
      entityId: id,
      details: {},
    });
    return { relationship: await repo.getRelationshipById(id) };
  });

  fastify.post('/v1/relationships/:id/end', async (request, reply) => {
    const ctx = auth(request);
    const role = roleOf(ctx);
    if (role !== 'owner_admin' && role !== 'contractor_admin') {
      return reply.status(403).send({ error: 'admin role required' });
    }
    const { id } = request.params as { id: string };
    const rel = await repo.getRelationshipById(id);
    if (!rel) return reply.status(404).send({ error: 'relationship not found' });
    if (ctx.actingOrgId !== rel.ownerOrgId && ctx.actingOrgId !== rel.contractorOrgId) {
      return reply.status(403).send({ error: 'not a party to this relationship' });
    }
    if (rel.status === 'ended') {
      return reply.status(409).send({ error: 'relationship already ended' });
    }
    await repo.updateRelationship(id, { status: 'ended', endedAt: new Date().toISOString() });
    await repo.appendAudit({
      ownerOrgId: rel.ownerOrgId,
      actorUserId: ctx.userId,
      actorOrgId: ctx.actingOrgId,
      action: 'relationship_ended',
      entityType: 'service_relationship',
      entityId: id,
      details: {},
    });
    return { relationship: await repo.getRelationshipById(id) };
  });

  fastify.get('/v1/sites/:id/audit.csv', async (request, reply) => {
    const ctx = auth(request);
    const { id } = request.params as { id: string };
    const site = await repo.getSite(id);
    if (!site) return reply.status(404).send({ error: 'site not found' });
    if ((await resolveWriteAccess(repo, ctx, id)) === 'denied') {
      return reply.status(403).send({ error: 'forbidden' });
    }
    const appliances = await repo.listAppliancesForSite(id);
    const rows = [];
    for (const a of appliances) {
      for (const e of await repo.listEventsForAppliance(a.id)) {
        rows.push({
          ...e,
          applianceId: a.id,
          authoredOrgId: (e as { authoredOrgId?: string }).authoredOrgId,
          recordedBy: (e as { recordedBy?: string }).recordedBy,
        });
      }
    }
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="audit-${id}.csv"`)
      .send(auditCsv(rows));
  });
}
