import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildChronicLeakPayload } from '../src/chronicLeak.js';
import { buildChronicLeakWorkbook } from '../src/epaWorkbook.js';
import { buildHandoffPack, copySheetRows, HAWK_LINKS } from '../src/handoffPack.js';
import { applianceSnapshotSchema, ledgerEventSchema, rulesetSchema, type LedgerEvent } from '@rce/domain';

const ruleset = rulesetSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../rulesets/AIM_ER_R_2026.1.0.json', import.meta.url), 'utf8'),
  ),
);

const APPLIANCE_ID = '01940000-0000-7000-8000-00000000c001';

const appliance = applianceSnapshotSchema.parse({
  id: APPLIANCE_ID,
  unique_description: 'Rack A',
  appliance_type: 'commercial_refrigeration',
  refrigerant_code: 'R-404A',
  full_charge_lbs: 200,
  full_charge_method: 'factory_nameplate',
  leak_calc_method: 'rolling_average',
  commissioned_on: '2025-01-01T00:00:00.000Z',
  charge_revisions: [],
});

function addEvent(id: string, occurredAt: string, lbs: number): LedgerEvent {
  return ledgerEventSchema.parse({
    id,
    event_type: 'refrigerant_add',
    occurred_at: occurredAt,
    quantity_lbs: lbs,
    warnings: [],
  });
}

function buildPayload() {
  return buildChronicLeakPayload({
    org: {
      name: 'Acme Cold Storage Inc',
      contactName: 'Dana Ruiz',
      contactPhone: '+1-555-0100',
      contactEmail: 'compliance@acmecold.example',
    },
    site: {
      name: 'Acme Plant 2',
      street: '400 Industrial Way',
      city: 'Columbus',
      state: 'OH',
      zip: '43215',
    },
    appliances: [appliance],
    eventsByApplianceId: new Map<string, LedgerEvent[]>([
      [
        APPLIANCE_ID,
        [
          addEvent('01940000-0000-7000-8000-00000000d001', '2026-02-10T00:00:00.000Z', 30),
          addEvent('01940000-0000-7000-8000-00000000d002', '2026-06-15T00:00:00.000Z', 45),
        ],
      ],
    ]),
    causeOfLossByApplianceId: new Map([[APPLIANCE_ID, 'Fitting failures caused losses during 2026.']]),
    repairActionsByApplianceId: new Map([
      [APPLIANCE_ID, 'Replaced fitting gaskets and pressure-tested both circuits.'],
    ]),
    refrigerantLookup: (code: string) => ({ code }),
    ruleset,
    year: 2026,
  });
}

describe('copySheetRows', () => {
  it('lists every form field and value for manual keying', () => {
    const rows = copySheetRows(buildPayload());
    const flat = rows.map((r) => r.join('|'));
    expect(flat).toContain('1|Company name|Acme Cold Storage Inc');
    expect(flat).toContain('2|ZIP|43215');
    expect(flat).toContain('3.1|Unique description|Rack A');
    expect(flat).toContain('3.1|Addition 1 date|2026-02-10');
    expect(flat).toContain('3.1|Addition 1 lbs|30.00');
    expect(flat).toContain('3.1|Retrofit/retirement plan (Y/N)|N');
    expect(flat).toContain('4.1|Cause of refrigerant loss|Fitting failures caused losses during 2026.');
  });
});

describe('buildHandoffPack', () => {
  it('packages workbook, checklist PDF, copy sheet, evidence index, and links', async () => {
    const payload = buildPayload();
    const workbook = await buildChronicLeakWorkbook(payload);
    const planDocument = new Uint8Array([1, 2, 3, 4]);

    const pack = buildHandoffPack({
      payload,
      workbook,
      attachments: [{ name: 'retrofit-plan.pdf', bytes: planDocument }],
      evidence: [
        { entityType: 'service_event', entityId: '01940000-0000-7000-8000-00000000d001', sha256: 'a'.repeat(64), detail: 'refrigerant_add 30.00 lb on 2026-02-10' },
        { entityType: 'compliance_report', entityId: 'report-1', sha256: 'b'.repeat(64), detail: 'payload hash frozen at approval' },
      ],
      cdxOrganizationId: 'CDX-ACME-01',
    });

    expect(pack.entries).toContain(pack.workbookName);
    expect(pack.workbookName).toBe('Chronic_Leak_Report_acme-plant-2_2026.xlsx');
    expect(pack.entries).toContain('attachments/retrofit-plan.pdf');

    const unzipped = unzipSync(pack.zip);
    expect(Buffer.from(unzipped[pack.workbookName]!).equals(workbook)).toBe(true);
    expect(Buffer.from(unzipped['attachments/retrofit-plan.pdf']!).equals(planDocument)).toBe(true);

    const checklist = Buffer.from(unzipped['submission-checklist.pdf']!);
    expect(checklist.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const checklistText = checklist.toString('latin1');
    expect(checklistText).toContain('Reporting year: 2026');
    expect(checklistText).toContain('CDX-ACME-01');
    expect(checklistText).toContain('CROMERR');

    const copySheet = Buffer.from(unzipped['copy-sheet.csv']!).toString('utf8');
    expect(copySheet).toContain('"1","Company name","Acme Cold Storage Inc"');

    const evidence = Buffer.from(unzipped['evidence-index.csv']!).toString('utf8');
    expect(evidence).toContain('service_event');
    expect(evidence).toContain('a'.repeat(64));

    const readme = Buffer.from(unzipped['README.txt']!).toString('utf8');
    for (const link of HAWK_LINKS) expect(readme).toContain(link);
  });
});
