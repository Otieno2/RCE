import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { rulesetSchema, type Ruleset } from '@rce/domain';
import { PostgresRepo } from '../src/pg.js';
import { resolveWriteAccess } from '../src/repo.js';

const RUN_PG = process.env.RCE_PG_INTEGRATION === '1';

const ruleset: Ruleset = rulesetSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../rulesets/AIM_ER_R_2026.1.0.json', import.meta.url), 'utf8'),
  ),
);

function migrationSql(name: string): string {
  return readFileSync(new URL(`../../../db/migrations/${name}`, import.meta.url), 'utf8');
}

describe.skipIf(!RUN_PG)('PostgresRepo integration', () => {
  let pg: InstanceType<typeof EmbeddedPostgres>;
  let dataDir: string;
  let repo: PostgresRepo;
  const port = 54329;

  const ORG = '01940000-0000-7000-8000-00000000aa01';
  const USER = '01940000-0000-7000-8000-00000000aa02';
  const SITE = '01940000-0000-7000-8000-00000000aa03';
  const APPLIANCE = '01940000-0000-7000-8000-00000000aa04';

  beforeAll(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'rce-pg-'));
    pg = new EmbeddedPostgres({
      databaseDir: dataDir,
      user: 'rce',
      password: 'rce-password',
      port,
      authMethod: 'password',
      persistent: false,
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('rce_test');
    const client = pg.getPgClient('rce_test');
    await client.connect();
    for (const name of ['0001_init.sql', '0002_triggers_rls_indexes.sql']) {
      await client.query(migrationSql(name));
    }
    await client.query(
      `insert into organizations (id, kind, name, contact_name, contact_phone, contact_email)
       values ($1, 'owner', 'Acme Cold Storage', 'Dana Ruiz', '+1-555-0100', 'compliance@acmecold.example')`,
      [ORG],
    );
    await client.query(
      `insert into user_profiles (id, full_name) values ($1, 'Test User')`,
      [USER],
    );
    await client.query(
      `insert into organizations (id, kind, name, contact_name, contact_phone, contact_email)
       values ($1, 'contractor', 'CoolFix Services', 'Lee Chan', '+1-555-0200', 'dispatch@coolfix.example')`,
      ['01940000-0000-7000-8000-00000000aa09'],
    );
    await client.query(
      `insert into memberships (org_id, user_id, role) values ($1, $2, 'owner_admin')`,
      [ORG, USER],
    );
    await client.query(
      `insert into sites (id, owner_org_id, name, street, city, state, zip, timezone)
       values ($1, $2, 'Plant 2', '400 Industrial Way', 'Columbus', 'OH', '43215', 'America/New_York')`,
      [SITE, ORG],
    );
    await client.query(
      `insert into refrigerants (code, name, contains_hfc, gwp_ar4) values ('R-448A', 'R-448A', true, 1273)`,
    );
    await client.query(
      `insert into regulatory_rulesets (id, regime, version, effective_from, status, rules, rules_sha256, source_refs)
       values (gen_random_uuid(), 'AIM_ER_R', '2026.1.0', '2026-01-01', 'active', $1::jsonb, 'integration-sha', '{}')`,
      [JSON.stringify(ruleset)],
    );
    await client.end();

    repo = new PostgresRepo(`postgres://rce:rce-password@127.0.0.1:${port}/rce_test`);
  }, 120_000);

  afterAll(async () => {
    await repo.close();
    await pg.stop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('persists appliances, events, determinations, and reads them back', async () => {
    await repo.insertAppliance(
      {
        id: APPLIANCE,
        ownerOrgId: ORG,
        siteId: SITE,
        uniqueDescription: 'Rack A',
        unique_description: 'Rack A',
        appliance_type: 'commercial_refrigeration',
        refrigerant_code: 'R-448A',
        full_charge_lbs: 200,
        full_charge_method: 'factory_nameplate',
        leak_calc_method: 'rolling_average',
        commissioned_on: '2025-01-01T00:00:00.000Z',
        status: 'active',
        has_ald: false,
        charge_revisions: [],
        manufacturer: 'Test',
        model: 'M-1',
        serial: 'S-1',
        ocrChargeUnconfirmed: false,
      },
      USER,
    );

    const stored = await repo.getAppliance(APPLIANCE);
    expect(stored?.unique_description).toBe('Rack A');
    expect(stored?.refrigerant_gwp_ar4).toBe(1273);
    expect(stored?.full_charge_lbs).toBe(200);

    const day = 86_400_000;
    await repo.appendEvent({
      id: '01940000-0000-7000-8000-00000000ab01',
      event_type: 'refrigerant_add',
      occurred_at: new Date(Date.now() - 5 * day).toISOString(),
      quantity_lbs: 20,
      payload: {},
      warnings: [],
      ownerOrgId: ORG,
      authoredOrgId: ORG,
      siteId: SITE,
      applianceId: APPLIANCE,
      recordedBy: USER,
    });
    await repo.appendEvent({
      id: '01940000-0000-7000-8000-00000000ab02',
      event_type: 'refrigerant_add',
      occurred_at: new Date(Date.now() - 1 * day).toISOString(),
      quantity_lbs: 30,
      payload: { note: 'second' },
      warnings: [],
      ownerOrgId: ORG,
      authoredOrgId: ORG,
      siteId: SITE,
      applianceId: APPLIANCE,
      recordedBy: USER,
    });

    expect(await repo.eventExists('01940000-0000-7000-8000-00000000ab01')).toBe(true);
    const events = await repo.listEventsForAppliance(APPLIANCE);
    expect(events).toHaveLength(2);
    expect(events[1]!.quantity_lbs).toBe(30);

    const appliance = await repo.getAppliance(APPLIANCE);
    const rulesetForDate = await repo.getRulesetForDate(new Date().toISOString());
    expect(rulesetForDate?.version).toBe('2026.1.0');

    const { MutationProcessor } = await import('../src/mutations.js');
    const processor = new MutationProcessor(repo);
    const ctx = {
      userId: USER,
      actingOrgId: ORG,
      memberships: [{ orgId: ORG, role: 'owner_admin' as const }],
    };
    const acks = await processor.processBatch(ctx, [
      {
        client_mutation_id: '01940000-0000-7000-8000-00000000ac01',
        type: 'create_event',
        payload: {
          event: {
            id: '01940000-0000-7000-8000-00000000ab03',
            appliance_id: APPLIANCE,
            event_type: 'leak_repair',
            occurred_at: new Date(Date.now() - 12 * 3_600_000).toISOString(),
            payload: {},
          },
        },
        device_id: '01940000-0000-7000-8000-00000000ad01',
        client_created_at: new Date().toISOString(),
        schema_version: 1,
      },
    ]);
    expect(acks[0]!.result).toBe('accepted');

    expect(await resolveWriteAccess(repo, ctx, SITE)).toBe('owner');

    await repo.insertChargeRevision({
      applianceId: APPLIANCE,
      fullChargeLbs: 180,
      method: 'calculated',
      reason: 'nameplate missing',
      effectiveAt: new Date().toISOString(),
      recordedBy: USER,
    });
    const afterRev = await repo.getAppliance(APPLIANCE);
    expect(afterRev?.full_charge_lbs).toBe(180);
    expect(afterRev?.charge_revisions).toHaveLength(1);
  });

  it('round-trips deadlines, relationships, reports, and files', async () => {
    const appliance = await repo.getAppliance(APPLIANCE);
    expect(appliance).toBeDefined();

    await repo.replaceDeadlines(APPLIANCE, [
      {
        ownerOrgId: ORG,
        siteId: SITE,
        applianceId: APPLIANCE,
        kind: 'repair_due',
        due_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        status: 'open',
        rule_ref: '84.106(d)',
        rulesetSha256: 'integration-sha',
      },
    ]);
    const deadlines = await repo.listDeadlinesForOrg(ORG);
    const openDeadlines = deadlines.filter((d) => d.status === 'open');
    expect(deadlines.some((d) => d.status === 'superseded')).toBe(true);
    expect(openDeadlines).toHaveLength(1);
    expect(openDeadlines[0]!.kind).toBe('repair_due');

    const CONTRACTOR = '01940000-0000-7000-8000-00000000aa09';
    await repo.insertRelationship({
      id: '01940000-0000-7000-8000-00000000aa0a',
      ownerOrgId: ORG,
      contractorOrgId: CONTRACTOR,
      status: 'active',
      scopeSiteIds: [SITE],
      startedAt: new Date().toISOString(),
      endedAt: null,
    });
    const rel = await repo.getRelationship(ORG, CONTRACTOR);
    expect(rel?.status).toBe('active');
    expect(rel?.scopeSiteIds).toEqual([SITE]);
    await repo.updateRelationship(rel!.id, { status: 'ended', endedAt: new Date().toISOString() });
    expect((await repo.getRelationship(ORG, CONTRACTOR))?.status).toBe('ended');

    await repo.insertReport({
      id: '01940000-0000-7000-8000-00000000aa0b',
      ownerOrgId: ORG,
      siteId: SITE,
      reportType: 'chronic_leak',
      reportingYear: 2026,
      status: 'draft',
      payload: { company: 'Acme Cold Storage', reportingYear: 2026, appliances: [] },
      payloadHash: null,
      exportFileId: null,
      hawkSubmission: null,
      rulesetSha256: 'integration-sha',
      createdBy: USER,
      approvedBy: null,
      approvedAt: null,
      createdAt: new Date().toISOString(),
    });
    const report = await repo.getReport('01940000-0000-7000-8000-00000000aa0b');
    expect(report?.status).toBe('draft');
    await repo.updateReport(report!.id, { status: 'approved', payloadHash: 'a'.repeat(64) });
    expect((await repo.getReport(report!.id))?.payloadHash).toBe('a'.repeat(64));

    await repo.insertFileRecord({
      id: '01940000-0000-7000-8000-00000000aa0c',
      ownerOrgId: ORG,
      kind: 'repair_photo',
      storageKey: `orgs/${ORG}/photo-1`,
      sha256: 'b'.repeat(64),
      mimeType: 'image/jpeg',
      sizeBytes: 10,
      status: 'pending_upload',
      capturedAt: null,
      uploadedAt: null,
      capturedBy: USER,
    });
    await repo.updateFileRecord('01940000-0000-7000-8000-00000000aa0c', {
      status: 'available',
      uploadedAt: new Date().toISOString(),
    });
    const file = await repo.getFileRecord('01940000-0000-7000-8000-00000000aa0c');
    expect(file?.status).toBe('available');

    const refrigerants = await repo.listRefrigerants();
    expect(refrigerants.some((r) => r.code === 'R-448A' && r.gwpAr4 === 1273)).toBe(true);

    const org = await repo.getOrganization(ORG);
    expect(org?.contactName).toBe('Dana Ruiz');
    const sites = await repo.listSitesForOrg(ORG);
    expect(sites.map((s) => s.id)).toContain(SITE);
  });
});
