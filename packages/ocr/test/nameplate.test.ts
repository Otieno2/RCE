import { describe, expect, it } from 'vitest';
import {
  KG_TO_LB,
  captureNameplate,
  extractNameplateFields,
  mergeNameplateDrafts,
  needsConfirmation,
  normalizeRefrigerantCode,
} from '../src/index.js';

const CLEAN_PLATE = [
  'SUPERMARKET REFRIGERATION SYSTEMS INC',
  'Manufacturer: PolarLine Industries',
  'Model: PL-450R-MP',
  'S/N: PL4520261184',
  'Refrigerant: R-404A',
  'Factory Charge: 12.5 LBS',
  'Made in USA',
].join('\n');

describe('normalizeRefrigerantCode', () => {
  it('collapses R410A, R-410A, and HFC-410A to one code', () => {
    expect(normalizeRefrigerantCode('R410A')).toBe('R-410A');
    expect(normalizeRefrigerantCode('R-410A')).toBe('R-410A');
    expect(normalizeRefrigerantCode('HFC-410A')).toBe('R-410A');
    expect(normalizeRefrigerantCode('r-134a')).toBe('R-134a');
  });
});

describe('extractNameplateFields', () => {
  it('reads a clean labeled plate with high confidence', () => {
    const draft = extractNameplateFields(CLEAN_PLATE);
    expect(draft.manufacturer).toBe('PolarLine Industries');
    expect(draft.model).toBe('PL-450R-MP');
    expect(draft.serial).toBe('PL4520261184');
    expect(draft.refrigerantCode).toBe('R-404A');
    expect(draft.charges).toHaveLength(1);
    expect(draft.charges[0]!.lbs).toBe(12.5);
    expect(draft.charges[0]!.rawUnit).toBe('lb');
    expect(needsConfirmation(draft)).toBe(false);
  });

  it('converts kilograms with the EPA factor and ounces to pounds', () => {
    const kg = extractNameplateFields('Refrigerant: R-448A\nFactory Charge: 5.7 KG');
    expect(kg.charges[0]!.lbs).toBeCloseTo(5.7 * KG_TO_LB, 2);
    expect(kg.charges[0]!.rawUnit).toBe('kg');

    const oz = extractNameplateFields('Charge: 24 OZ\nRefrigerant R-134a');
    expect(oz.charges[0]!.lbs).toBe(1.5);
  });

  it('returns per-circuit charges for multi-circuit nameplates', () => {
    const draft = extractNameplateFields(
      [
        'Model: DUO-2X',
        'Circuit 1 Charge: 8.5 LBS R-407C',
        'Circuit 2 Charge: 6.0 LBS R-407C',
      ].join('\n'),
    );
    expect(draft.charges).toHaveLength(2);
    expect(draft.charges[0]!.circuit).toBe('Circuit 1');
    expect(draft.charges[0]!.lbs).toBe(8.5);
    expect(draft.charges[1]!.circuit).toBe('Circuit 2');
    expect(draft.charges[1]!.lbs).toBe(6);
  });

  it('flags low-confidence and missing fields for the confirmation screen', () => {
    // Dirty plate: no labels, partially readable.
    const draft = extractNameplateFields('PL-45R\n404A\n12.5 LBS');
    expect(draft.model).toBeNull();
    expect(draft.lowConfidenceFields).toContain('model');
    expect(draft.lowConfidenceFields).toContain('serial');
    expect(draft.lowConfidenceFields).toContain('manufacturer');
    expect(needsConfirmation(draft)).toBe(true);
    // No code-shaped token (needs the R- prefix): stays null and flagged.
    expect(draft.refrigerantCode).toBeNull();
    expect(draft.lowConfidenceFields).toContain('refrigerant');
    // A standalone "12.5 LBS" line still yields a charge candidate.
    expect(draft.charges[0]!.lbs).toBe(12.5);
  });

  it('recognizes refrigerant variants without labels (HFC-410A)', () => {
    const draft = extractNameplateFields('MODEL: TX-90\nHFC-410A\nCHARGE: 9.0 LBS');
    expect(draft.refrigerantCode).toBe('R-410A');
  });
});

describe('captureNameplate (§4.5 pipeline)', () => {
  it('does not use the cloud fallback when the on-device read is confident', async () => {
    const result = await captureNameplate(CLEAN_PLATE, {
      cloudAvailable: true,
      cloudText: CLEAN_PLATE,
    });
    expect(result.cloudUsed).toBe(false);
    expect(result.draft.model).toBe('PL-450R-MP');
  });

  it('merges the cloud fallback only into missing or low-confidence fields', async () => {
    const dirtyPlate = 'PL-45R\nR-448A\n12.5 LBS';
    const cloudText = [
      'Manufacturer: PolarLine Industries',
      'Model: PL-450R',
      'S/N: PL4520261184',
      'Refrigerant: R-448A',
      'Factory Charge: 12.5 LBS',
    ].join('\n');
    const result = await captureNameplate(dirtyPlate, {
      cloudAvailable: true,
      cloudText,
    });
    expect(result.cloudUsed).toBe(true);
    expect(result.draft.model).toBe('PL-450R');
    expect(result.draft.manufacturer).toBe('PolarLine Industries');
    expect(result.draft.serial).toBe('PL4520261184');
    // Cloud never overwrites a confident on-device read.
    expect(result.draft.refrigerantCode).toBe('R-448A');
    expect(result.draft.charges[0]!.lbs).toBe(12.5);
  });

  it('skips the cloud when it is unavailable (offline-first)', async () => {
    const result = await captureNameplate('PL-45R\nR-448A', { cloudText: 'anything' });
    expect(result.cloudUsed).toBe(false);
    expect(needsConfirmation(result.draft)).toBe(true);
  });
});

describe('mergeNameplateDrafts', () => {
  it('keeps the higher-confidence value for shared fields', () => {
    // On-device serial only matched as a dense token (positional, low confidence).
    const onDevice = extractNameplateFields('R-404A\nPL4520261184');
    const cloud = extractNameplateFields('Model: PL-450R-MP\nS/N: WRONG999\nR-404A');
    const merged = mergeNameplateDrafts(onDevice, cloud);
    // Cloud serial is a labeled read (0.92) and beats the positional guess (0.55).
    expect(merged.serial).toBe('WRONG999');
    // On-device refrigerant matched the code at 0.95 and wins.
    expect(merged.refrigerantCode).toBe('R-404A');
    expect(merged.model).toBe('PL-450R-MP');
  });
});
