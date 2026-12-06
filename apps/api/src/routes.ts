import type { FastifyInstance } from 'fastify';
import type { AuthContext, TokenVerifier } from './auth.js';
import { UnauthorizedError } from './auth.js';
import { auditCsv } from './auditCsv.js';
import { MutationProcessor } from './mutations.js';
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
