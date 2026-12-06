import { parseRuleset, type Ruleset } from '@rce/domain';

export function loadRuleset(json: unknown): Ruleset {
  return parseRuleset(json);
}

export function selectRuleset(
  rulesets: unknown[],
  atIso: string,
): Ruleset {
  const at = atIso.slice(0, 10);
  const parsed = rulesets
    .map((r) => parseRuleset(r))
    .filter((r) => r.effective_from <= at && (!r.effective_to || r.effective_to >= at))
    .sort((a, b) => (a.effective_from < b.effective_from ? 1 : -1));
  const selected = parsed[0];
  if (!selected) {
    throw new Error(`no ruleset effective on ${at}`);
  }
  return selected;
}

export function rulesetIsPromotable(ruleset: Ruleset): boolean {
  return ruleset.verify.length === 0;
}
