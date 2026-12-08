import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { applianceSnapshotSchema, ledgerEventSchema, rulesetSchema, type LedgerEvent } from '@rce/domain';
import { buildChronicLeakPayload } from '../src/chronicLeak.js';
import {
  applianceTypeToTemplate,
  buildChronicLeakWorkbook,
  stateToTemplateName,
} from '../src/epaWorkbook.js';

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

function buildPayloadInput(): Parameters<typeof buildChronicLeakPayload>[0] {
  return {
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
    causeOfLossByApplianceId: new Map([
      [APPLIANCE_ID, 'Fitting failures caused losses during 2026.'],
    ]),
    repairActionsByApplianceId: new Map([
      [APPLIANCE_ID, 'Replaced fitting gaskets and pressure-tested both circuits.'],
    ]),
    refrigerantLookup: (code: string) => ({ code }),
    ruleset,
    year: 2026,
  };
}

function buildPayload() {
  return buildChronicLeakPayload(buildPayloadInput());
}

function buildPayloadWithPlanEvents() {
  return buildChronicLeakPayload({
    ...buildPayloadInput(),
    eventsByApplianceId: new Map<string, LedgerEvent[]>([
      [
        APPLIANCE_ID,
        [
          addEvent('01940000-0000-7000-8000-00000000f001', '2026-02-01T00:00:00.000Z', 50),
          ledgerEventSchema.parse({
            id: '01940000-0000-7000-8000-00000000f002',
            event_type: 'leak_repair',
            occurred_at: '2026-03-01T00:00:00.000Z',
            payload: { elect_plan: true },
          }),
          ledgerEventSchema.parse({
            id: '01940000-0000-7000-8000-00000000f003',
            event_type: 'note',
            occurred_at: '2026-03-15T00:00:00.000Z',
            payload: { plan_date: '2026-03-15T00:00:00.000Z' },
          }),
        ],
      ],
    ]),
  });
}

async function loadWorkbook(): Promise<ExcelJS.Workbook> {
  const bytes = await buildChronicLeakWorkbook(buildPayload());
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  return workbook;
}

describe('EPA chronic leak workbook (form 3520-36)', () => {
  it('maps appliance types and state abbreviations to template list values', () => {
    expect(applianceTypeToTemplate('commercial_refrigeration')).toBe('Commercial Refrigeration');
    expect(applianceTypeToTemplate('industrial_process_refrigeration')).toBe(
      'Industrial Process Refrigeration',
    );
    expect(applianceTypeToTemplate('comfort_cooling')).toBe('Comfort Cooling and Other');
    expect(applianceTypeToTemplate('other')).toBe('Comfort Cooling and Other');
    expect(stateToTemplateName('OH')).toBe('Ohio');
    expect(stateToTemplateName('PR')).toBe('Puerto Rico');
    expect(stateToTemplateName('Ontario')).toBe('Ontario');
  });

  it('fills sections 1 and 2 with company and facility data', async () => {
    const wb = await loadWorkbook();
    const company = wb.getWorksheet('Company & Facility Information')!;
    expect(company.getCell('B14').value).toBe('Acme Cold Storage Inc');
    expect(company.getCell('B15').value).toBe(2026);
    expect(company.getCell('B16').value).toBe('Dana Ruiz');
    expect(company.getCell('B17').value).toBe('+1-555-0100');
    expect(company.getCell('B18').value).toBe('compliance@acmecold.example');
    expect(company.getCell('A23').value).toBe('Acme Plant 2');
    expect(company.getCell('B23').value).toBe('400 Industrial Way');
    expect(company.getCell('C23').value).toBe('Columbus');
    expect(company.getCell('D23').value).toBe('Ohio');
    expect(company.getCell('E23').value).toBe('43215');
  });

  it('fills section 3 appliance rows including dated additions and follow-up test', async () => {
    const wb = await loadWorkbook();
    const leaking = wb.getWorksheet('Leaking Appliances')!;
    expect(leaking.getCell('A14').value).toBe('Acme Plant 2');
    expect(leaking.getCell('B14').value).toBe('Rack A');
    expect(leaking.getCell('C14').value).toBe('Commercial Refrigeration');
    expect(leaking.getCell('D14').value).toBe('R-404A');
    expect(leaking.getCell('E14').value).toBeNull();
    expect(leaking.getCell('F14').value).toBe(200);
    const annualLoss = leaking.getCell('G14').value;
    expect(annualLoss).toBeDefined();
    // Row 2 must stay untouched: only qualifying appliances are listed.
    expect(leaking.getCell('B15').value).toBeNull();
    const additionDate = leaking.getCell('H14').value as Date;
    expect(additionDate).toBeInstanceOf(Date);
    expect(additionDate.getUTCFullYear()).toBe(2026);
    expect(additionDate.getUTCMonth()).toBe(1);
    expect(additionDate.getUTCDate()).toBe(10);
    expect(leaking.getCell('I14').value).toBe(30);
    expect((leaking.getCell('J14').value as Date).getUTCDate()).toBe(15);
    expect(leaking.getCell('K14').value).toBe(45);
    // Third addition slot must remain empty.
    expect(leaking.getCell('L14').value).toBeNull();
    expect(leaking.getCell('M14').value).toBeNull();
    // No plan on file for the default fixture: column U 'N', column V blank.
    expect(leaking.getCell('U14').value).toBe('N');
    expect(leaking.getCell('V14').value).toBeNull();
  });

  it('fills columns U and V when a retrofit plan is on file', async () => {
    const withPlan = buildPayloadWithPlanEvents();
    const bytes = await buildChronicLeakWorkbook(withPlan);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const leaking = wb.getWorksheet('Leaking Appliances')!;
    expect(leaking.getCell('U14').value).toBe('Y');
    const completion = leaking.getCell('V14').value as Date;
    expect(completion).toBeInstanceOf(Date);
    expect(completion.getUTCFullYear()).toBe(2027);
    expect(completion.getUTCMonth()).toBe(2);
    expect(completion.getUTCDate()).toBe(15);
  });

  it('fills section 4 narratives and preserves the EPA form structure', async () => {
    const wb = await loadWorkbook();
    const cause = wb.getWorksheet('Cause & Repair')!;
    expect(cause.getCell('B14').value).toBe('Fitting failures caused losses during 2026.');
    expect(cause.getCell('C14').value).toBe(
      'Replaced fitting gaskets and pressure-tested both circuits.',
    );
    // The EPA form's own structure survives the round-trip.
    expect(wb.getWorksheet('Instructions')).toBeDefined();
    expect(cause.getCell('A14').formula).toContain('Leaking Appliances');
    const leaking = wb.getWorksheet('Leaking Appliances')!;
    expect(leaking.tables['Section3SummaryofChronicallyLeakingAppliancesTable']).toBeDefined();
  });

  it('writes only values that conform to the template lookup lists', async () => {
    const wb = await loadWorkbook();
    const lists = wb.getWorksheet('Lists')!;
    const columnSet = (column: string) => {
      const set = new Set<string>();
      for (let row = 3; row <= lists.rowCount; row++) {
        const value = lists.getCell(`${column}${row}`).value;
        if (typeof value === 'string') set.add(value);
      }
      return set;
    };
    const applianceTypes = columnSet('E');
    const refrigerants = columnSet('H');
    const states = columnSet('N');
    const leaking = wb.getWorksheet('Leaking Appliances')!;
    expect(applianceTypes.has(leaking.getCell('C14').value as string)).toBe(true);
    expect(refrigerants.has(leaking.getCell('D14').value as string)).toBe(true);
    const company = wb.getWorksheet('Company & Facility Information')!;
    expect(states.has(company.getCell('D23').value as string)).toBe(true);
  });
});
