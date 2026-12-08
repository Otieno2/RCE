import { readFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import type { ChronicLeakPayload } from './chronicLeak.js';

export const EPA_CHRONIC_LEAK_TEMPLATE = new URL(
  '../templates/hfc-chronic-leak-report-3520-36.xlsx',
  import.meta.url,
);

const FIRST_APPLIANCE_ROW = 14;
const MAX_APPLIANCE_ROWS = 200; // template table spans rows 14..213
const MAX_ADDITIONS = 6; // template has columns for six dated additions

const APPLIANCE_TYPE_TO_TEMPLATE: Record<string, string> = {
  commercial_refrigeration: 'Commercial Refrigeration',
  industrial_process_refrigeration: 'Industrial Process Refrigeration',
};

const STATE_TO_NAME: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
  CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan',
  MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota',
  OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee',
  TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  AS: 'American Samoa', GU: 'Guam', MP: 'Northern Mariana Islands',
  PR: 'Puerto Rico', VI: 'U.S. Virgin Islands',
};

export function stateToTemplateName(state: string): string {
  return STATE_TO_NAME[state.toUpperCase()] ?? state;
}

export function applianceTypeToTemplate(applianceType: string): string {
  return APPLIANCE_TYPE_TO_TEMPLATE[applianceType] ?? 'Comfort Cooling and Other';
}

function asDate(iso: string): Date | null {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(iso);
}

function asNumber(value: string | number): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Fill the official EPA HFC Chronic Leak Report form (EPA #3520-36) with the
 * report payload. Loads the vendored template so the EPA layout, styles, tables,
 * sheet protection, and data validation are preserved. Sheet protection blocks
 * UI edits only — programmatic cell writes are unaffected.
 */
export async function buildChronicLeakWorkbook(
  payload: ChronicLeakPayload,
  templatePath: URL | string = EPA_CHRONIC_LEAK_TEMPLATE,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  // exceljs declares its own Buffer type that predates @types/node generics.
  const bytes = Buffer.from(await readFile(templatePath)) as unknown as Parameters<
    typeof workbook.xlsx.load
  >[0];
  await workbook.xlsx.load(bytes);

  const company = workbook.getWorksheet('Company & Facility Information');
  const leaking = workbook.getWorksheet('Leaking Appliances');
  const cause = workbook.getWorksheet('Cause & Repair');
  if (!company || !leaking || !cause) {
    throw new Error('EPA template is missing required sheets');
  }

  // Section 1: Company Identification.
  company.getCell('B14').value = payload.company;
  company.getCell('B15').value = payload.reportingYear;
  company.getCell('B16').value = payload.ownerOperator.name;
  company.getCell('B17').value = payload.ownerOperator.phone;
  company.getCell('B18').value = payload.ownerOperator.email;

  // Section 2: Facility Identification (first data row of the table).
  company.getCell('A23').value = payload.facility.name;
  company.getCell('B23').value = payload.facility.street;
  company.getCell('C23').value = payload.facility.city;
  company.getCell('D23').value = stateToTemplateName(payload.facility.state);
  company.getCell('E23').value = payload.facility.zip;

  // Section 3: Summary of Chronically Leaking Appliances. The template's Lists
  // sheet has spacer columns: B=years, E=appliance types, H=refrigerant types.
  // Unknown refrigerants are written as 'Other' with the code in column E,
  // matching the form's "If Other Refrigerant, Specify" field.
  const templateRefrigerants = new Set<string>();
  const lists = workbook.getWorksheet('Lists');
  if (lists) {
    for (let row = 3; row <= lists.rowCount; row++) {
      const value = lists.getCell(`H${row}`).value;
      if (typeof value === 'string') templateRefrigerants.add(value);
    }
  }

  payload.appliances.slice(0, MAX_APPLIANCE_ROWS).forEach((appliance, index) => {
    const row = FIRST_APPLIANCE_ROW + index;
    leaking.getCell(`A${row}`).value = payload.facility.name;
    leaking.getCell(`B${row}`).value = appliance.uniqueDescription;
    leaking.getCell(`C${row}`).value = applianceTypeToTemplate(appliance.applianceType);
    const knownRefrigerant = templateRefrigerants.has(appliance.refrigerantType);
    leaking.getCell(`D${row}`).value = knownRefrigerant ? appliance.refrigerantType : 'Other';
    if (!knownRefrigerant) {
      leaking.getCell(`E${row}`).value = appliance.refrigerantComponents
        ? `${appliance.refrigerantType} (${appliance.refrigerantComponents})`
        : appliance.refrigerantType;
    }
    const fullCharge = asNumber(appliance.fullChargeLbs);
    if (fullCharge !== null) leaking.getCell(`F${row}`).value = fullCharge;
    const annualLoss = asNumber(appliance.annualLossPct);
    if (annualLoss !== null) leaking.getCell(`G${row}`).value = annualLoss;
    appliance.additions.slice(0, MAX_ADDITIONS).forEach((addition, i) => {
      const date = asDate(addition.date);
      const lbs = asNumber(addition.lbs);
      if (date) leaking.getCell(`${String.fromCharCode(72 + i * 2)}${row}`).value = date;
      if (lbs !== null) {
        leaking.getCell(`${String.fromCharCode(73 + i * 2)}${row}`).value = lbs;
      }
    });
    if (appliance.lastFollowupTestOn) {
      const followup = asDate(appliance.lastFollowupTestOn);
      if (followup) leaking.getCell(`T${row}`).value = followup;
    }
    // Columns U (retrofit/retirement plan Y/N) and V (anticipated completion
    // date) come from the server-owned plan state on the leak events.
    leaking.getCell(`U${row}`).value = appliance.retrofitPlan;
    if (appliance.retrofitPlan === 'Y' && appliance.anticipatedCompletionOn) {
      const completion = asDate(appliance.anticipatedCompletionOn);
      if (completion) leaking.getCell(`V${row}`).value = completion;
    }
  });

  // Section 4: Cause of Refrigerant Loss and Repair Actions Taken. The
  // appliance-id column is a formula mirroring Section 3; fill B and C.
  payload.appliances.slice(0, MAX_APPLIANCE_ROWS).forEach((appliance, index) => {
    const row = FIRST_APPLIANCE_ROW + index;
    cause.getCell(`B${row}`).value = appliance.causeOfLoss;
    cause.getCell(`C${row}`).value = appliance.repairActions;
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
