import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { rulesetSchema, type Ruleset } from '@rce/domain';
import { devTokenVerifier } from '../src/auth.js';
import { InMemoryRepo } from '../src/memory.js';
import { buildApp } from '../src/routes.js';

const ruleset: Ruleset = rulesetSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../rulesets/AIM_ER_R_2026.1.0.json', import.meta.url), 'utf8'),
  ),
);

const OWNER_ORG = '01940000-0000-7000-8000-00000000a001';
const USER = '01940000-0000-7000-8000-00000000a002';
const SITE = '01940000-0000-7000-8000-00000000a003';
const APPLIANCE = '01940000-0000-7000-8000-00000000a004';
const EV1 = '01940000-0000-7000-8000-00000000b001';
const EV2 = '01940000-0000-7000-8000-00000000b002';
const REPAIR = '01940000-0000-7000-8000-00000000b003';
const VERIFY1 = '01940000-0000-7000-8000-00000000b004';
const VERIFY2 = '01940000-0000-7000-8000-00000000b005';

const DAY = 86_400_000;

function token(role: string, orgId = OWNER_ORG): string {
  return `Bearer dev:${USER}:${orgId}:${role}`;
}

function nowIso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

const DEVICE_ID = '01940000-0000-7000-8000-00000000d001';

function envelopeExtra(clientMutationId?: string) {
  return {
    client_mutation_id: clientMutationId ?? randomUUID(),
    device_id: DEVICE_ID,
    client_created_at: nowIso(0),
    schema_version: 1,
  };
}

async function seed(): Promise<InMemoryRepo> {
  const repo = new InMemoryRepo();
  repo.ruleset = { rules: ruleset, sha256: 'test-sha256', version: '2026.1.0' };
  repo.refrigerants = [
    { code: 'R-448A', name: 'R-448A', components: null, gwpAr4: 1273 },
    { code: 'R-404A', name: 'R-404A', components: null, gwpAr4: 3922 },
  ];
  repo.organizations.set(OWNER_ORG, {
    id: OWNER_ORG,
    kind: 'owner',
    name: 'Acme Cold Storage',
    contactName: 'Dana Ruiz',
    contactPhone: '+1-555-0100',
    contactEmail: 'compliance@acmecold.example',
  });
  repo.sites.set(SITE, {
    id: SITE,
    ownerOrgId: OWNER_ORG,
    name: 'Plant 2',
    street: '400 Industrial Way',
    city: 'Columbus',
    state: 'OH',
    zip: '43215',
    timezone: 'America/New_York',
  });
  return repo;
}

function app(repo: InMemoryRepo) {
  const fastify = Fastify({ logger: false });
  buildApp(fastify, repo, devTokenVerifier());
  return fastify;
}

function createApplianceMutation() {
  return {
    ...envelopeExtra(),
    type: 'create_appliance',
    payload: {
      appliance: {
        id: APPLIANCE,
        site_id: SITE,
        unique_description: 'Rack A',
        appliance_type: 'commercial_refrigeration',
        refrigerant_code: 'R-448A',
        full_charge_lbs: 200,
        full_charge_method: 'factory_nameplate',
        leak_calc_method: 'rolling_average',
        commissioned_on: nowIso(-400 * DAY),
      },
    },
  };
}

describe('Phase 1 MVP path', () => {
  it('rejects unauthenticated requests', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const res = await fastify.inject({ method: 'GET', url: '/v1/sites' });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  it('creates an appliance and enforces duplicate descriptions', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const res = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin') },
      payload: { mutations: [createApplianceMutation()] },
    });
    const ack = (res.json() as { acks: { result: string }[] }).acks[0]!;
    expect(ack.result).toBe('accepted');

    const dup = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin') },
      payload: { mutations: [createApplianceMutation()] },
    });
    const dupAck = (dup.json() as { acks: { result: string; code?: string }[] }).acks[0]!;
    expect(dupAck.result).toBe('rejected');
    expect(dupAck.code).toBe('duplicate');
    await fastify.close();
  });

  it('runs the full lifecycle: exceed, repair, verify, resolve with inspection deadline', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const post = (mutations: unknown[]) =>
      fastify.inject({
        method: 'POST',
        url: '/v1/mutations',
        headers: { authorization: token('owner_admin') },
        payload: { mutations },
      });
    const ackOf = (res: { json: () => unknown }) =>
      (res.json() as { acks: { result: string; code?: string; warnings?: string[] }[] }).acks[0]!;

    await post([createApplianceMutation()]);

    const add1 = await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e001'),
        type: 'create_event',
        payload: {
          event: {
            id: EV1,
            appliance_id: APPLIANCE,
            event_type: 'refrigerant_add',
            occurred_at: nowIso(-300 * DAY),
            quantity_lbs: 20,
            payload: {},
          },
        },
      },
    ]);
    expect(ackOf(add1).result).toBe('accepted');

    const add2 = await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e002'),
        type: 'create_event',
        payload: {
          event: {
            id: EV2,
            appliance_id: APPLIANCE,
            event_type: 'refrigerant_add',
            occurred_at: nowIso(-2 * DAY),
            quantity_lbs: 30,
            payload: {},
          },
        },
      },
    ]);
    const add2Ack = ackOf(add2);
    expect(add2Ack.result).toBe('accepted');

    const leakEvents = await repo.listLeakEventsForOrg(OWNER_ORG);
    expect(leakEvents).toHaveLength(1);
    expect(leakEvents[0]!.status).toBe('repair_due');
    expect(leakEvents[0]!.trigger_event_id).toBe(EV2);
    expect(leakEvents[0]!.leak_rate_pct).toBe('25.00');

    const repairDue = [...repo.deadlines.values()]
      .find((d) => d.kind === 'repair_due' && d.status === 'open');
    expect(repairDue).toBeDefined();
    expect(repairDue!.rule_ref).toBe('84.106(d)');

    const noop = await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e003'),
        type: 'create_event',
        payload: {
          event: {
            id: EV2,
            appliance_id: APPLIANCE,
            event_type: 'refrigerant_add',
            occurred_at: nowIso(-2 * DAY),
            quantity_lbs: 30,
            payload: {},
          },
        },
      },
    ]);
    expect(ackOf(noop).result).toBe('accepted_noop');

    await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e004'),
        type: 'create_event',
        payload: {
          event: {
            id: REPAIR,
            appliance_id: APPLIANCE,
            event_type: 'leak_repair',
            occurred_at: nowIso(-1 * DAY),
            payload: { leak_locations: 'liquid line fitting' },
          },
        },
      },
    ]);
    await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e005'),
        type: 'create_event',
        payload: {
          event: {
            id: VERIFY1,
            appliance_id: APPLIANCE,
            event_type: 'verification_initial',
            occurred_at: nowIso(-1 * DAY + 3_600_000),
            payload: { passed: true },
          },
        },
      },
    ]);
    const followup = await post([
      { ...envelopeExtra('01940000-0000-7000-8000-00000000e006'),
        type: 'create_event',
        payload: {
          event: {
            id: VERIFY2,
            appliance_id: APPLIANCE,
            event_type: 'verification_followup',
            occurred_at: nowIso(-1 * DAY + 7_200_000),
            payload: { passed: true },
          },
        },
      },
    ]);
    expect(ackOf(followup).result).toBe('accepted');

    const resolved = await repo.listLeakEventsForOrg(OWNER_ORG);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]!.status).toBe('resolved_repaired');
    expect(resolved[0]!.closed).toBe(true);

    const inspection = [...repo.deadlines.values()]
      .find((d) => d.kind === 'inspection_due' && d.status === 'open');
    expect(inspection).toBeDefined();
    expect(inspection!.rule_ref).toBe('84.106(g)');

    const transitions = repo.transitions;
    const statuses = transitions.filter((t) => t.leakEventId === resolved[0]!.id).map((t) => t.toStatus);
    expect(statuses).toContain('repair_due');
    expect(statuses).toContain('resolved_repaired');
    await fastify.close();
  });

  it('serves timeline, leak-events, deadlines, rulesets, and audit.csv', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const headers = { authorization: token('owner_admin') };
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: { mutations: [createApplianceMutation()] },
    });
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: {
        mutations: [
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e001'),
        type: 'create_event',
            payload: {
              event: {
                id: EV1,
                appliance_id: APPLIANCE,
                event_type: 'refrigerant_add',
                occurred_at: nowIso(-300 * DAY),
                quantity_lbs: 20,
                payload: {},
              },
            },
          },
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e002'),
            type: 'create_event',
            payload: {
              event: {
                id: EV2,
                appliance_id: APPLIANCE,
                event_type: 'refrigerant_add',
                occurred_at: nowIso(-2 * DAY),
                quantity_lbs: 30,
                payload: {},
              },
            },
          },
        ],
      },
    });

    const sites = await fastify.inject({ method: 'GET', url: '/v1/sites', headers });
    expect(sites.statusCode).toBe(200);
    expect((sites.json() as { sites: { id: string }[] }).sites[0]!.id).toBe(SITE);

    const appliances = await fastify.inject({
      method: 'GET',
      url: `/v1/sites/${SITE}/appliances`,
      headers,
    });
    expect((appliances.json() as { appliances: unknown[] }).appliances).toHaveLength(1);

    const timeline = await fastify.inject({
      method: 'GET',
      url: `/v1/appliances/${APPLIANCE}/timeline`,
      headers,
    });
    const timelineBody = timeline.json() as {
      events: { id: string }[];
      leakEvents: { status: string }[];
      deadlines: { kind: string }[];
    };
    expect(timelineBody.events.some((e) => e.id === EV1)).toBe(true);
    expect(timelineBody.leakEvents[0]!.status).toBe('repair_due');
    expect(timelineBody.deadlines.some((d) => d.kind === 'repair_due')).toBe(true);

    const leakEvents = await fastify.inject({
      method: 'GET',
      url: '/v1/leak-events?status=repair_due',
      headers,
    });
    expect((leakEvents.json() as { leakEvents: unknown[] }).leakEvents).toHaveLength(1);

    const deadlines = await fastify.inject({
      method: 'GET',
      url: '/v1/deadlines?kind=repair_due',
      headers,
    });
    expect((deadlines.json() as { deadlines: unknown[] }).deadlines).toHaveLength(1);

    const active = await fastify.inject({ method: 'GET', url: '/v1/rulesets/active', headers });
    const activeBody = active.json() as { ruleset: { version: string; sha256: string } | null };
    expect(activeBody.ruleset?.version).toBe('2026.1.0');
    expect(activeBody.ruleset?.sha256).toBe('test-sha256');

    const csv = await fastify.inject({
      method: 'GET',
      url: `/v1/sites/${SITE}/audit.csv`,
      headers,
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('event_id');
    expect(csv.body).toContain(EV1);
    await fastify.close();
  });

  it('enforces roles and site access', async () => {
    const repo = await seed();
    const fastify = app(repo);
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin') },
      payload: { mutations: [createApplianceMutation()] },
    });

    const viewer = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_viewer') },
      payload: {
        mutations: [
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e007'),
        type: 'create_event',
            payload: {
              event: {
                id: '01940000-0000-7000-8000-00000000b009',
                appliance_id: APPLIANCE,
                event_type: 'note',
                occurred_at: nowIso(0),
                payload: {},
              },
            },
          },
        ],
      },
    });
    const viewerAck = (viewer.json() as { acks: { result: string; code?: string }[] }).acks[0]!;
    expect(viewerAck.result).toBe('rejected');
    expect(viewerAck.code).toBe('forbidden');

    const outsider = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin', '01940000-0000-7000-8000-00000000a099') },
      payload: {
        mutations: [
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e008'),
        type: 'create_event',
            payload: {
              event: {
                id: '01940000-0000-7000-8000-00000000b010',
                appliance_id: APPLIANCE,
                event_type: 'note',
                occurred_at: nowIso(0),
                payload: {},
              },
            },
          },
        ],
      },
    });
    const outsiderAck = (outsider.json() as { acks: { result: string; code?: string }[] }).acks[0]!;
    expect(outsiderAck.result).toBe('rejected');
    expect(outsiderAck.code).toBe('forbidden');

    const tech = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('technician') },
      payload: {
        mutations: [
          {
            ...envelopeExtra(),
            type: 'create_charge_revision',
            payload: {
              appliance_id: APPLIANCE,
              full_charge_lbs: 180,
              method: 'calculated',
              reason: 'nameplate missing',
              effective_at: nowIso(0),
            },
          },
        ],
      },
    });
    const techAck = (tech.json() as { acks: { result: string; code?: string }[] }).acks[0]!;
    expect(techAck.result).toBe('rejected');
    expect(techAck.code).toBe('forbidden');

    const unsupported = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: token('owner_admin') },
      payload: {
        mutations: [{ ...envelopeExtra(), type: 'register_file', payload: {} }],
      },
    });
    const unsupportedAck = (unsupported.json() as { acks: { result: string; code?: string }[] })
      .acks[0]!;
    expect(unsupportedAck.result).toBe('rejected');
    expect(unsupportedAck.code).toBe('validation_failed');
    await fastify.close();
  });

  it('flags charge revisions for review and recomputes determinations', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const headers = { authorization: token('owner_admin') };
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: { mutations: [createApplianceMutation()] },
    });
    const rev = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: {
        mutations: [
          {
            ...envelopeExtra(),
            type: 'create_charge_revision',
            payload: {
              appliance_id: APPLIANCE,
              full_charge_lbs: 100,
              method: 'calculated',
              reason: 'nameplate missing',
              effective_at: nowIso(-400 * DAY),
            },
          },
        ],
      },
    });
    const revAck = (rev.json() as { acks: { result: string; warnings?: string[] }[] }).acks[0]!;
    expect(revAck.result).toBe('accepted');
    expect(revAck.warnings).toContain('appliance_flagged_for_review');

    const timeline = await fastify.inject({
      method: 'GET',
      url: `/v1/appliances/${APPLIANCE}/timeline`,
      headers,
    });
    expect((timeline.json() as { appliance: { full_charge_lbs: number } }).appliance.full_charge_lbs).toBe(100);
    await fastify.close();
  });
});

describe('Phase 1 relationships and report lifecycle', () => {
  const CONTRACTOR_ORG = '01940000-0000-7000-8000-00000000a005';
  const CONTRACTOR_USER = '01940000-0000-7000-8000-00000000a006';

  async function seedWithContractor(): Promise<InMemoryRepo> {
    const repo = await seed();
    repo.organizations.set(CONTRACTOR_ORG, {
      id: CONTRACTOR_ORG,
      kind: 'contractor',
      name: "Bob's Refrigeration LLC",
      contactName: null,
      contactPhone: null,
      contactEmail: null,
    });
    return repo;
  }

  function dateNDaysAgo(days: number): string {
    return new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  }

  it('invites, accepts, scopes contractor access, and ends the relationship', async () => {
    const repo = await seedWithContractor();
    const fastify = app(repo);
    const ownerHeaders = { authorization: token('owner_admin') };
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: ownerHeaders,
      payload: { mutations: [createApplianceMutation()] },
    });

    const invited = await fastify.inject({
      method: 'POST',
      url: '/v1/relationships/invite',
      headers: ownerHeaders,
      payload: { contractor_org_id: CONTRACTOR_ORG, scope_site_ids: [SITE] },
    });
    expect(invited.statusCode).toBe(201);
    const relId = (invited.json() as { relationship: { id: string } }).relationship.id;

    const beforeAccept = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: `Bearer dev:${CONTRACTOR_USER}:${CONTRACTOR_ORG}:technician` },
      payload: {
        mutations: [
          { ...envelopeExtra(), type: 'create_event', payload: { event: { id: '01940000-0000-7000-8000-00000000b011', appliance_id: APPLIANCE, event_type: 'note', occurred_at: nowIso(0), payload: {} } } },
        ],
      },
    });
    expect((beforeAccept.json() as { acks: { code?: string }[] }).acks[0]!.code).toBe('forbidden');

    const wrongAcceptor = await fastify.inject({
      method: 'POST',
      url: `/v1/relationships/${relId}/accept`,
      headers: ownerHeaders,
    });
    expect(wrongAcceptor.statusCode).toBe(403);

    const accepted = await fastify.inject({
      method: 'POST',
      url: `/v1/relationships/${relId}/accept`,
      headers: { authorization: `Bearer dev:${CONTRACTOR_USER}:${CONTRACTOR_ORG}:contractor_admin` },
    });
    expect(accepted.statusCode).toBe(200);
    expect((accepted.json() as { relationship: { status: string } }).relationship.status).toBe('active');

    const afterAccept = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: `Bearer dev:${CONTRACTOR_USER}:${CONTRACTOR_ORG}:technician` },
      payload: {
        mutations: [
          { ...envelopeExtra(), type: 'create_event', payload: { event: { id: '01940000-0000-7000-8000-00000000b012', appliance_id: APPLIANCE, event_type: 'note', occurred_at: nowIso(0), payload: {} } } },
        ],
      },
    });
    expect((afterAccept.json() as { acks: { result: string }[] }).acks[0]!.result).toBe('accepted');

    const ended = await fastify.inject({
      method: 'POST',
      url: `/v1/relationships/${relId}/end`,
      headers: ownerHeaders,
    });
    expect((ended.json() as { relationship: { status: string } }).relationship.status).toBe('ended');

    const afterEnd = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: { authorization: `Bearer dev:${CONTRACTOR_USER}:${CONTRACTOR_ORG}:technician` },
      payload: {
        mutations: [
          { ...envelopeExtra(), type: 'create_event', payload: { event: { id: '01940000-0000-7000-8000-00000000b013', appliance_id: APPLIANCE, event_type: 'note', occurred_at: nowIso(0), payload: {} } } },
        ],
      },
    });
    expect((afterEnd.json() as { acks: { code?: string }[] }).acks[0]!.code).toBe('forbidden');
    await fastify.close();
  });

  it('runs the chronic-leak report lifecycle with staleness on data change', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const ownerHeaders = { authorization: token('owner_admin') };
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: ownerHeaders,
      payload: { mutations: [createApplianceMutation()] },
    });
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: ownerHeaders,
      payload: {
        mutations: [
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e001'), type: 'create_event', payload: { event: { id: EV1, appliance_id: APPLIANCE, event_type: 'refrigerant_add', occurred_at: nowIso(-5 * DAY), quantity_lbs: 20, payload: {} } } },
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e002'), type: 'create_event', payload: { event: { id: EV2, appliance_id: APPLIANCE, event_type: 'refrigerant_add', occurred_at: nowIso(-1 * DAY), quantity_lbs: 30, payload: {} } } },
        ],
      },
    });

    const draft = await fastify.inject({
      method: 'POST',
      url: '/v1/reports',
      headers: ownerHeaders,
      payload: { site_id: SITE, report_type: 'chronic_leak', year: 2026 },
    });
    expect(draft.statusCode).toBe(201);
    const draftBody = draft.json() as {
      report: { id: string; status: string };
      issues: { severity: string; code: string }[];
    };
    expect(draftBody.report.status).toBe('draft');
    const codes = draftBody.issues.map((i) => i.code);
    expect(codes).toContain('narrative.cause_empty');
    expect(codes).toContain('narrative.repairs_empty');

    const reportId = draftBody.report.id;

    const prematureApprove = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/approve`,
      headers: ownerHeaders,
    });
    expect(prematureApprove.statusCode).toBe(422);

    const edited = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/edit`,
      headers: ownerHeaders,
      payload: {
        narratives: [
          {
            unique_description: 'Rack A',
            cause_of_loss: `Fitting failures caused losses on ${dateNDaysAgo(5)} and ${dateNDaysAgo(1)}.`,
            repair_actions: 'Replaced fitting gaskets and pressure-tested both circuits.',
          },
        ],
      },
    });
    expect(edited.statusCode).toBe(200);
    const editedBody = edited.json() as { report: { status: string }; issues: { severity: string }[] };
    expect(editedBody.report.status).toBe('needs_review');
    expect(editedBody.issues.some((i) => i.severity === 'blocker')).toBe(false);

    const contractorApprove = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/approve`,
      headers: { authorization: `Bearer dev:${CONTRACTOR_USER}:${CONTRACTOR_ORG}:contractor_admin` },
    });
    expect(contractorApprove.statusCode).toBe(403);

    const approved = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/approve`,
      headers: ownerHeaders,
    });
    expect(approved.statusCode).toBe(200);
    const approvedBody = approved.json() as { report: { status: string; payloadHash: string } };
    expect(approvedBody.report.status).toBe('approved');
    expect(approvedBody.report.payloadHash).toMatch(/^[0-9a-f]{64}$/);

    const reApprove = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/approve`,
      headers: ownerHeaders,
    });
    expect(reApprove.statusCode).toBe(409);

    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: ownerHeaders,
      payload: {
        mutations: [
          { ...envelopeExtra(), type: 'create_event', payload: { event: { id: '01940000-0000-7000-8000-00000000b014', appliance_id: APPLIANCE, event_type: 'note', occurred_at: nowIso(-1 * DAY), payload: {} } } },
        ],
      },
    });
    const stale = await repo.reports.get(reportId)!;
    expect(stale!.status).toBe('needs_review');

    const reEdited = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/edit`,
      headers: ownerHeaders,
      payload: {
        narratives: [
          {
            unique_description: 'Rack A',
            cause_of_loss: `Fitting failures caused losses on ${dateNDaysAgo(5)} and ${dateNDaysAgo(1)}.`,
            repair_actions: 'Replaced fitting gaskets and pressure-tested both circuits.',
          },
        ],
      },
    });
    expect(reEdited.statusCode).toBe(200);

    const reApproved = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/approve`,
      headers: ownerHeaders,
    });
    expect((reApproved.json() as { report: { status: string } }).report.status).toBe('approved');

    const beforeExport = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/submission`,
      headers: ownerHeaders,
      payload: { submission_id: 'HAWK-1', submitted_by: 'dana', submitted_at: nowIso(0) },
    });
    expect(beforeExport.statusCode).toBe(409);

    const exported = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/export`,
      headers: ownerHeaders,
    });
    const exportBody = exported.json() as {
      report: { status: string; exportFileId: string | null };
      file_id: string;
      file_name: string;
      sha256: string;
      download_url: string;
    };
    expect(exportBody.report.status).toBe('exported');
    expect(exportBody.report.exportFileId).toBe(exportBody.file_id);
    expect(exportBody.file_name).toMatch(/\.xlsx$/);
    expect(exportBody.download_url).toBe(`/v1/files/${exportBody.file_id}/content`);

    const download = await fastify.inject({
      method: 'GET',
      url: exportBody.download_url,
      headers: ownerHeaders,
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toContain('spreadsheetml');
    const { createHash: ch } = await import('node:crypto');
    expect(ch('sha256').update(download.rawPayload).digest('hex')).toBe(exportBody.sha256);
    // The EPA form signature: OMB number on the Instructions sheet.
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(download.rawPayload as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    expect(workbook.getWorksheet('Instructions')!.getCell('B1').value).toContain('2060-0760');
    expect(workbook.getWorksheet('Company & Facility Information')!.getCell('B14').value).toBe(
      'Acme Cold Storage',
    );

    // HAWK handoff pack (spec §8.4), generated at export time.
    const pack = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/handoff-pack`,
      headers: ownerHeaders,
    });
    const packBody = pack.json() as {
      file_id: string;
      file_name: string;
      sha256: string;
      download_url: string;
    };
    expect(pack.statusCode).toBe(200);
    expect(packBody.file_name).toMatch(/hawk-handoff-pack-2026-.*\.zip$/);
    const packDownload = await fastify.inject({
      method: 'GET',
      url: packBody.download_url,
      headers: ownerHeaders,
    });
    expect(packDownload.statusCode).toBe(200);
    expect(packDownload.headers['content-type']).toContain('application/zip');
    expect(ch('sha256').update(packDownload.rawPayload).digest('hex')).toBe(packBody.sha256);
    const unzipped = unzipSync(new Uint8Array(packDownload.rawPayload));
    expect(Object.keys(unzipped)).toContain('submission-checklist.pdf');
    expect(Object.keys(unzipped)).toContain('copy-sheet.csv');
    expect(Object.keys(unzipped)).toContain('evidence-index.csv');
    expect(Object.keys(unzipped).some((n) => n.startsWith('Chronic_Leak_Report_'))).toBe(true);
    expect(Buffer.from(unzipped['copy-sheet.csv']!).toString('utf8')).toContain('Acme Cold Storage');

    const submitted = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/submission`,
      headers: ownerHeaders,
      payload: { submission_id: 'HAWK-1', submitted_by: 'dana', submitted_at: nowIso(0) },
    });
    const submittedBody = submitted.json() as {
      report: { status: string; hawkSubmission: { submission_id: string } | null };
    };
    expect(submittedBody.report.status).toBe('submitted');
    expect(submittedBody.report.hawkSubmission?.submission_id).toBe('HAWK-1');

    // Confirmation download (kind hawk_confirmation) attaches to the submission.
    const confirmFileId = '01940000-0000-7000-8000-00000000fa01';
    const confirmRegister = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers: ownerHeaders,
      payload: {
        mutations: [
          {
            client_mutation_id: '01940000-0000-7000-8000-00000000fb01',
            type: 'register_file',
            payload: {
              file: {
                id: confirmFileId,
                kind: 'hawk_confirmation',
                sha256: 'c'.repeat(64),
                mime_type: 'application/pdf',
                size_bytes: 4,
              },
            },
            device_id: '01940000-0000-7000-8000-00000000fc01',
            client_created_at: nowIso(0),
            schema_version: 1,
          },
        ],
      },
    });
    expect(confirmRegister.statusCode).toBe(200);
    const confirmation = await fastify.inject({
      method: 'POST',
      url: `/v1/reports/${reportId}/confirmation`,
      headers: ownerHeaders,
      payload: { file_id: confirmFileId },
    });
    const confirmationBody = confirmation.json() as {
      report: { hawkSubmission: { confirmation_file_id?: string } | null };
    };
    expect(confirmation.statusCode).toBe(200);
    expect(confirmationBody.report.hawkSubmission?.confirmation_file_id).toBe(confirmFileId);

    await fastify.close();
  });
});

describe('Phase 1 files and audit packets', () => {
  const FILE_ID = '01940000-0000-7000-8000-00000000f001';
  const BAD_FILE_ID = '01940000-0000-7000-8000-00000000f002';

  it('registers, uploads, and verifies a file; quarantines hash mismatches', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const headers = { authorization: token('technician') };
    const bytes = Buffer.from('repair photo bytes for the ledger');

    const registered = await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: {
        mutations: [
          {
            ...envelopeExtra(),
            type: 'register_file',
            payload: {
              file: {
                id: FILE_ID,
                kind: 'repair_photo',
                sha256: createHash('sha256').update(bytes).digest('hex'),
                mime_type: 'image/jpeg',
                size_bytes: bytes.length,
                captured_at: nowIso(-3_600_000),
              },
            },
          },
        ],
      },
    });
    expect((registered.json() as { acks: { result: string }[] }).acks[0]!.result).toBe('accepted');

    const presigned = await fastify.inject({
      method: 'POST',
      url: `/v1/files/${FILE_ID}/presign`,
      headers,
    });
    expect(presigned.statusCode).toBe(200);
    const upload = (presigned.json() as { upload: { url: string; method: string } }).upload;
    expect(upload.method).toBe('PUT');
    expect(upload.url).toContain(FILE_ID);

    const uploaded = await fastify.inject({
      method: 'PUT',
      url: `/v1/files/${FILE_ID}/content`,
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      payload: bytes,
    });
    expect((uploaded.json() as { stored: boolean }).stored).toBe(true);

    const completed = await fastify.inject({
      method: 'POST',
      url: `/v1/files/${FILE_ID}/complete`,
      headers,
    });
    expect((completed.json() as { file: { status: string } }).file.status).toBe('available');

    const again = await fastify.inject({
      method: 'POST',
      url: `/v1/files/${FILE_ID}/presign`,
      headers,
    });
    expect(again.statusCode).toBe(409);

    const badBytes = Buffer.from('tampered bytes');
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: {
        mutations: [
          {
            ...envelopeExtra(),
            type: 'register_file',
            payload: {
              file: {
                id: BAD_FILE_ID,
                kind: 'nameplate_photo',
                sha256: createHash('sha256').update(Buffer.from('original bytes')).digest('hex'),
                mime_type: 'image/jpeg',
                size_bytes: badBytes.length,
              },
            },
          },
        ],
      },
    });
    await fastify.inject({
      method: 'PUT',
      url: `/v1/files/${BAD_FILE_ID}/content`,
      headers: { ...headers, 'content-type': 'application/octet-stream' },
      payload: badBytes,
    });
    const badComplete = await fastify.inject({
      method: 'POST',
      url: `/v1/files/${BAD_FILE_ID}/complete`,
      headers,
    });
    expect(badComplete.statusCode).toBe(422);
    const badRecord = await repo.getFileRecord(BAD_FILE_ID);
    expect(badRecord!.status).toBe('quarantined');
    await fastify.close();
  });

  it('builds a deterministic audit packet with a manifest', async () => {
    const repo = await seed();
    const fastify = app(repo);
    const headers = { authorization: token('owner_admin') };
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: { mutations: [createApplianceMutation()] },
    });
    await fastify.inject({
      method: 'POST',
      url: '/v1/mutations',
      headers,
      payload: {
        mutations: [
          { ...envelopeExtra('01940000-0000-7000-8000-00000000e001'), type: 'create_event', payload: { event: { id: EV1, appliance_id: APPLIANCE, event_type: 'refrigerant_add', occurred_at: nowIso(-5 * DAY), quantity_lbs: 20, payload: {} } } },
        ],
      },
    });

    const packet = await fastify.inject({
      method: 'POST',
      url: '/v1/audit-packets',
      headers,
      payload: { site_id: SITE },
    });
    const body = packet.json() as {
      queued: boolean;
      manifest: { event_count: number; events_csv_sha256: string; ruleset_sha256: string | null };
      csv: string;
    };
    expect(body.queued).toBe(true);
    expect(body.manifest.event_count).toBe(1);
    expect(body.manifest.ruleset_sha256).toBe('test-sha256');
    expect(body.csv).toContain(EV1);

    const again = await fastify.inject({
      method: 'POST',
      url: '/v1/audit-packets',
      headers,
      payload: { site_id: SITE },
    });
    const againBody = again.json() as { manifest: { events_csv_sha256: string } };
    expect(againBody.manifest.events_csv_sha256).toBe(body.manifest.events_csv_sha256);

    const outsider = await fastify.inject({
      method: 'POST',
      url: '/v1/audit-packets',
      headers: { authorization: token('owner_admin', '01940000-0000-7000-8000-00000000a099') },
      payload: { site_id: SITE },
    });
    expect(outsider.statusCode).toBe(403);
    await fastify.close();
  });
});
