import { normalizeRefrigerantCode } from './codes.js';

/**
 * Field parsers for refrigerant nameplates (spec §4.5).
 *
 * FA-OCR-1: OCR never writes a legal field without explicit confirmation.
 * Everything this module produces is a *draft* — the confirmation screen must
 * be the only path that turns a draft into appliance data
 * (source = 'ocr', charge marked unconfirmed until a person confirms).
 */

export type ChargeUnit = 'lb' | 'oz' | 'kg';

/** KG to LB conversion factor specified in EPA's form instructions (§4.5). */
export const KG_TO_LB = 2.2046;

export type ChargeReading = {
  /** Charge converted to pounds (2 decimals). */
  lbs: number;
  rawUnit: ChargeUnit;
  rawText: string;
  /** Circuit label for multi-circuit nameplates (e.g. "Circuit 1"). */
  circuit: string | null;
  confidence: number;
};

export type NameplateField = 'manufacturer' | 'model' | 'serial' | 'refrigerant' | 'charge';

export type NameplateDraft = {
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  /** Normalized refrigerant code, e.g. R-410A (variants R410A / HFC-410A collapse). */
  refrigerantCode: string | null;
  /** One reading per circuit; single-circuit plates yield exactly one entry. */
  charges: ChargeReading[];
  rawText: string;
  fieldConfidence: Record<string, number>;
  /** Fields absent or below CONFIDENT_THRESHOLD — highlighted on the confirmation screen. */
  lowConfidenceFields: NameplateField[];
  engine: string;
};

/** A candidate below this confidence triggers the cloud fallback / highlight. */
export const CONFIDENT_THRESHOLD = 0.75;
/** Labeled match on the plate ("Model: XYZ"). */
const LABELED_CONFIDENCE = 0.92;
/** Unlabeled positional/regex match. */
const POSITIONAL_CONFIDENCE = 0.55;
/** Refrigerant codes are highly distinctive; a code-shaped token is near-certain. */
const REFRIGERANT_CODE_CONFIDENCE = 0.95;

const REFRIGERANT_CODE_RE = /\b(?:R|HFC|HCFC)[- ]?(\d{3})([A-Z]{1,2})?\b/i;
const UNIT_RE = /\b(lbs?|pounds?|ounces?|ozs?|kgs?|kilograms?)\b/i;

function labeled(rawLine: string, patterns: RegExp[]): { value: string; confidence: number } | null {
  for (const re of patterns) {
    // "Model: ABC-123", "MODEL NO. ABC-123", "MOD - ABC-123".
    const m = re.exec(rawLine);
    if (m && m[1] !== undefined && m[1].trim()) {
      return { value: m[1].trim(), confidence: LABELED_CONFIDENCE };
    }
  }
  return null;
}

/** A standalone "12.5 LBS" line on an otherwise dirty plate. */
const STANDALONE_CONFIDENCE = 0.8;

function parseChargeLine(line: string): { amount: number; unit: ChargeUnit } | null {
  // "12.5 LBS", "12 lb 8 oz", "5.7 KG", "12-8" (lb-oz shorthand on some plates).
  const amountUnit = /(\d+(?:\.\d+)?)\s*(lbs?|pounds?|ounces?|ozs?|kgs?|kilograms?)\b/i.exec(line);
  if (amountUnit) {
    const amount = Number(amountUnit[1]);
    const unitRaw = (amountUnit[2] ?? '').toLowerCase();
    const unit: ChargeUnit = unitRaw.startsWith('k')
      ? 'kg'
      : unitRaw.startsWith('o')
        ? 'oz'
        : 'lb';
    return { amount, unit };
  }
  const lbOz = /\b(\d{1,2})\s*(?:lb|lbs)?\s*[- ]\s*(\d{1,2})\s*(?:oz)?\b(?!\d)/i.exec(line);
  if (lbOz && /\bcharge\b/i.test(line)) {
    return { amount: Number(lbOz[1]) + Number(lbOz[2]) / 16, unit: 'oz' };
  }
  return null;
}

function toLbs(amount: number, unit: ChargeUnit): number {
  if (unit === 'kg') return Math.round(amount * KG_TO_LB * 100) / 100;
  if (unit === 'oz') return Math.round((amount / 16) * 100) / 100;
  return Math.round(amount * 100) / 100;
}

/**
 * Parse raw on-device OCR text (ML Kit output or any plain-text engine) into a
 * NameplateDraft. Pure function: no I/O, deterministic.
 */
export function extractNameplateFields(rawText: string, engine = 'heuristic-text-v1'): NameplateDraft {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const fieldConfidence: Record<string, number> = {};
  let manufacturer: string | null = null;
  let model: string | null = null;
  let serial: string | null = null;
  let refrigerantCode: string | null = null;
  const charges: ChargeReading[] = [];

  let currentCircuit: string | null = null;

  for (const line of lines) {
    // Multi-circuit plates: "Circuit 1 — 8.5 lb" or "CKT 2".
    const circuitLabel = /\b(?:circuit|ckt)\s*#?\s*(\d+)\b/i.exec(line);
    if (circuitLabel) currentCircuit = `Circuit ${circuitLabel[1]}`;

    if (manufacturer === null) {
      const hit = labeled(line, [
        /\b(?:manufacturer|mfr|mfg|made by)\b[:.\-]?\s*(.+)$/i,
      ]);
      if (hit) {
        manufacturer = hit.value;
        fieldConfidence.manufacturer = hit.confidence;
      }
    }
    if (model === null) {
      const hit = labeled(line, [
        /\bmodel\b(?:\s*(?:no|number|#)\.?)?\b[:.\-]?\s*(.+)$/i,
        /\bmod\.?\s*[:.\-]\s*(.+)$/i,
      ]);
      if (hit) {
        model = hit.value;
        fieldConfidence.model = hit.confidence;
      }
    }
    if (serial === null) {
      const hit = labeled(line, [
        /\b(?:serial|ser)\b(?:\s*(?:no|number|#)\.?)?\b[:.\-]?\s*([A-Z0-9][A-Z0-9\/\-]{2,})$/i,
        /\bs\/n\b[:.\-]?\s*([A-Z0-9][A-Z0-9\/\-]{2,})$/i,
      ]);
      if (hit) {
        serial = hit.value;
        fieldConfidence.serial = hit.confidence;
      }
    }
    if (refrigerantCode === null) {
      const hit = labeled(line, [
        /\brefrigerant\b[:.\-]?\s*([A-Z0-9\- ]{2,12})$/i,
        /\bcharge\b[^:]*:\s*(R[- ]?\d{3}[A-Z]{0,2})\s*$/i,
      ]);
      if (hit && REFRIGERANT_CODE_RE.test(hit.value)) {
        refrigerantCode = normalizeRefrigerantCode(hit.value);
        fieldConfidence.refrigerant = REFRIGERANT_CODE_CONFIDENCE;
      } else {
        // Refrigerant codes are distinctive enough to trust without a label.
        const bare = REFRIGERANT_CODE_RE.exec(line);
        if (bare) {
          refrigerantCode = normalizeRefrigerantCode(bare[0]);
          fieldConfidence.refrigerant = REFRIGERANT_CODE_CONFIDENCE;
        }
      }
    }
    // Charges accumulate: every line that names a quantity + unit next to
    // charge wording (or carries a circuit label) is a candidate reading.
    const chargeHit = parseChargeLine(line);
    if (chargeHit) {
      const standalone = /^\d+(?:\.\d+)?\s*(?:lbs?|pounds?|ounces?|ozs?|kgs?|kilograms?)$/i.test(
        line,
      );
      if (circuitLabel || standalone || /\bcharge\b|\brefrigerant\b/i.test(line)) {
        const confidence = standalone ? STANDALONE_CONFIDENCE : LABELED_CONFIDENCE;
        charges.push({
          lbs: toLbs(chargeHit.amount, chargeHit.unit),
          rawUnit: chargeHit.unit,
          rawText: line,
          circuit: currentCircuit,
          confidence,
        });
        fieldConfidence.charge = Math.max(fieldConfidence.charge ?? 0, confidence);
      }
    }
  }

  // Positional fallbacks for fields no label matched.
  if (serial === null) {
    // Serial plates often show "S/N-less" dense alphanumeric token after the model.
    const dense = /\b([A-Z]{1,3}\d{6,}[A-Z0-9]*)\b/.exec(rawText.replace(/\n/g, ' '));
    if (dense && dense[1] !== undefined) {
      serial = dense[1];
      fieldConfidence.serial = POSITIONAL_CONFIDENCE;
    }
  }

  const draft: NameplateDraft = {
    manufacturer,
    model,
    serial,
    refrigerantCode,
    charges,
    rawText,
    fieldConfidence,
    lowConfidenceFields: [],
    engine,
  };
  draft.lowConfidenceFields = lowConfidenceFieldsOf(draft);
  return draft;
}

const ALL_FIELDS: NameplateField[] = ['manufacturer', 'model', 'serial', 'refrigerant', 'charge'];

/** Fields missing entirely or captured below the confidence threshold. */
export function lowConfidenceFieldsOf(draft: NameplateDraft): NameplateField[] {
  const low: NameplateField[] = [];
  for (const field of ALL_FIELDS) {
    const valuePresent =
      field === 'manufacturer'
        ? draft.manufacturer !== null
        : field === 'model'
          ? draft.model !== null
          : field === 'serial'
            ? draft.serial !== null
            : field === 'refrigerant'
              ? draft.refrigerantCode !== null
              : draft.charges.length > 0;
    const confidence = draft.fieldConfidence[field] ?? 0;
    if (!valuePresent || confidence < CONFIDENT_THRESHOLD) low.push(field);
  }
  return low;
}

/**
 * Merge an on-device draft with a cloud-vision fallback draft (§4.5): the cloud
 * result only fills fields that are missing or low-confidence on-device; for
 * shared fields the higher confidence wins. Never overwrites a confident
 * on-device read with a cloud guess.
 */
export function mergeNameplateDrafts(onDevice: NameplateDraft, cloud: NameplateDraft): NameplateDraft {
  const merged: NameplateDraft = {
    ...onDevice,
    fieldConfidence: { ...onDevice.fieldConfidence },
    charges: [...onDevice.charges],
  };
  const take = (field: NameplateField, value: string | null, confidence: number | undefined) => {
    if (value === null) return;
    const existing = merged.fieldConfidence[field] ?? 0;
    if (confidence !== undefined && confidence > existing) {
      merged.fieldConfidence[field] = confidence;
      if (field === 'manufacturer') merged.manufacturer = value;
      else if (field === 'model') merged.model = value;
      else if (field === 'serial') merged.serial = value;
      else if (field === 'refrigerant') merged.refrigerantCode = value;
    } else if (existing === 0) {
      merged.fieldConfidence[field] = POSITIONAL_CONFIDENCE;
      if (field === 'manufacturer') merged.manufacturer = value;
      else if (field === 'model') merged.model = value;
      else if (field === 'serial') merged.serial = value;
      else if (field === 'refrigerant') merged.refrigerantCode = value;
    }
  };
  take('manufacturer', cloud.manufacturer, cloud.fieldConfidence.manufacturer);
  take('model', cloud.model, cloud.fieldConfidence.model);
  take('serial', cloud.serial, cloud.fieldConfidence.serial);
  take('refrigerant', cloud.refrigerantCode, cloud.fieldConfidence.refrigerant);
  if (merged.charges.length === 0 && cloud.charges.length > 0) {
    merged.charges = cloud.charges;
    merged.fieldConfidence.charge = cloud.fieldConfidence.charge ?? POSITIONAL_CONFIDENCE;
  }
  merged.lowConfidenceFields = lowConfidenceFieldsOf(merged);
  return merged;
}

/** FA-OCR-1: true while any legally material field still lacks a confident read. */
export function needsConfirmation(draft: NameplateDraft): boolean {
  return draft.lowConfidenceFields.length > 0;
}

export function chargesSummary(draft: NameplateDraft): string {
  return draft.charges
    .map((c) => (c.circuit ? `${c.circuit}: ${c.lbs} lb` : `${c.lbs} lb`))
    .join('; ');
}

// Re-exported for callers that validate against UNIT_RE-shaped text.
export { UNIT_RE as CHARGE_UNIT_RE };
