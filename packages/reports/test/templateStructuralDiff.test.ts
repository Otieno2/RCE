import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { applianceSnapshotSchema, ledgerEventSchema, rulesetSchema, type LedgerEvent } from '@rce/domain';
import { buildChronicLeakPayload } from '../src/chronicLeak.js';
import { buildChronicLeakWorkbook, EPA_CHRONIC_LEAK_TEMPLATE } from '../src/epaWorkbook.js';

/**
 * EX-5 (spec §8.5): a CI structural diff fills the template with fixture data
 * and compares the result against the pristine file. ExcelJS re-serializes the
 * package (ADR-0002 — even sheet part numbering changes), so the comparison is
 * semantic: identical sheet order, identical cell grids, identical media and
 * tables, and the ONLY value differences must land in the field map's writable
 * cells.
 */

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

function buildFixturePayload() {
  return buildChronicLeakPayload({
    org: {
      name: 'Structural Diff Co',
      contactName: 'Dana Ruiz',
      contactPhone: '+1-555-0100',
      contactEmail: 'compliance@example',
    },
    site: { name: 'Diff Plant', street: '1 Test Way', city: 'Columbus', state: 'OH', zip: '43215' },
    appliances: [appliance],
    eventsByApplianceId: new Map<string, LedgerEvent[]>([
      [APPLIANCE_ID, [addEvent('01940000-0000-7000-8000-00000000d001', '2026-02-10T00:00:00.000Z', 30)]],
    ]),
    causeOfLossByApplianceId: new Map([[APPLIANCE_ID, 'diff cause']]),
    repairActionsByApplianceId: new Map([[APPLIANCE_ID, 'diff repairs']]),
    refrigerantLookup: (code: string) => ({ code }),
    ruleset,
    year: 2026,
  });
}

function columnNumber(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/**
 * Cells the field map is allowed to write (spec §8.5 EX-2): Section 1 B14:B18,
 * Section 2 A23:E23, Section 3 rows 14-213 A:V, Section 4 rows 14-213 B:C.
 */
function fieldWritable(sheetName: string, address: string): boolean {
  const match = /^([A-Z]+)(\d+)$/.exec(address);
  if (!match) return false;
  const col = columnNumber(match[1]!);
  const row = Number(match[2]!);
  if (sheetName === 'Company & Facility Information') {
    return (col <= 5 && row === 23) || (match[1] === 'B' && row >= 14 && row <= 18);
  }
  if (sheetName === 'Leaking Appliances') {
    return row >= 14 && row <= 213 && col <= 22; // A..V
  }
  if (sheetName === 'Cause & Repair') {
    return row >= 14 && row <= 213 && (match[1] === 'B' || match[1] === 'C');
  }
  return false;
}

function normalizeValue(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return `D:${value.getTime()}`;
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('formula' in value) {
      return `F:${String(value.formula)}=${normalizeValue((value.result ?? null) as ExcelJS.CellValue)}`;
    }
    if ('text' in value) return String(value.text);
    if ('error' in value) return `E:${String(value.error)}`;
  }
  return String(value);
}

function collectValues(worksheet: ExcelJS.Worksheet): Map<string, string> {
  const values = new Map<string, string>();
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (cell) => {
      values.set(cell.address, normalizeValue(cell.value));
    });
  });
  return values;
}

describe('EX-5 structural diff: generated workbook vs pristine template', () => {
  it('only changes cell values inside the field map; structure is preserved', async () => {
    const generated = await buildChronicLeakWorkbook(buildFixturePayload());

    const load = async (bytes: Buffer): Promise<ExcelJS.Workbook> => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(bytes as unknown as Parameters<typeof wb.xlsx.load>[0]);
      return wb;
    };
    const pristineWb = await load(readFileSync(EPA_CHRONIC_LEAK_TEMPLATE));
    const generatedWb = await load(generated);

    // Identical sheets, in order.
    expect(generatedWb.worksheets.map((ws) => ws.name)).toEqual(
      pristineWb.worksheets.map((ws) => ws.name),
    );

    for (const pristineSheet of pristineWb.worksheets) {
      const generatedSheet = generatedWb.getWorksheet(pristineSheet.name)!;
      const before = collectValues(pristineSheet);
      const after = collectValues(generatedSheet);

      // No cell that was populated in the pristine template may disappear.
      const disappeared = [...before.keys()].filter((address) => !after.has(address));
      expect(disappeared, `cells lost: ${disappeared.join(', ')}`).toEqual([]);

      // Newly populated cells must be field-map writes only.
      const added = [...after.keys()].filter((address) => !before.has(address));
      const outside = added.filter((address) => !fieldWritable(pristineSheet.name, address));
      expect(outside, `cells filled outside the field map: ${outside.join(', ')}`).toEqual([]);

      // Existing values may only change inside the field map.
      for (const [address, beforeValue] of before) {
        const afterValue = after.get(address)!;
        if (beforeValue !== afterValue) {
          expect(
            fieldWritable(pristineSheet.name, address),
            `unexpected value change outside the field map: ${pristineSheet.name}!${address}`,
          ).toBe(true);
        }
      }
    }

    // Section 1 must have actually been filled.
    const company = generatedWb.getWorksheet('Company & Facility Information')!;
    expect(company.getCell('B14').value).toBe('Structural Diff Co');

    // Tables survive with their names.
    const tablesOf = (wb: ExcelJS.Workbook): string[] =>
      wb.worksheets
        .flatMap((ws) => Object.values(ws.tables ?? {}).map((t) => t.name))
        .sort();
    expect(tablesOf(generatedWb)).toEqual(tablesOf(pristineWb));

    // Media survives byte-for-byte.
    const pristineZip = unzipSync(new Uint8Array(readFileSync(EPA_CHRONIC_LEAK_TEMPLATE)));
    const generatedZip = unzipSync(new Uint8Array(generated));
    for (const name of Object.keys(pristineZip)) {
      if (name.startsWith('xl/media/')) {
        expect(
          Buffer.from(pristineZip[name]!).equals(Buffer.from(generatedZip[name]!)),
          `media part changed: ${name}`,
        ).toBe(true);
      }
    }
    // Shared strings: pristine set must survive (values may be added).
    const decode = (xml: string): string =>
      xml
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
    const ssA = Buffer.from(pristineZip['xl/sharedStrings.xml']!).toString('utf8');
    const ssB = decode(Buffer.from(generatedZip['xl/sharedStrings.xml']!).toString('utf8'));
    for (const match of ssA.matchAll(/<t[^>]*>([^<]+)<\/t>/g)) {
      expect(ssB).toContain(decode(match[1]!));
    }
  });
});
