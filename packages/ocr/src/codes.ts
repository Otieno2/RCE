export const REFRIGERANT_CODE_ALIASES: Record<string, string> = {
  R410A: 'R-410A',
  HFC410A: 'R-410A',
  R134A: 'R-134a',
  HFC134A: 'R-134a',
  R404A: 'R-404A',
  R407C: 'R-407C',
  R448A: 'R-448A',
  R449A: 'R-449A',
  R32: 'R-32',
};

export function normalizeRefrigerantCode(input: string): string {
  const key = input.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  return REFRIGERANT_CODE_ALIASES[key] ?? input.trim().toUpperCase();
}
