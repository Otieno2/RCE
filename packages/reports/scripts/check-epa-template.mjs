#!/usr/bin/env node
/**
 * EX-7 (spec §8.5): weekly job that checks EPA's reporting resources page for
 * a changed template file (by hash) and alerts the team by failing. Run in CI
 * on a schedule; a failure means EPA published a new revision — follow
 * packages/reports/templates/PROVENANCE.md to replace it (with a field-map
 * review) before the next export.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const TEMPLATE_URL =
  'https://www.epa.gov/system/files/documents/2026-02/hfc-chronic-leak-report-3520-36.xlsx';
const LOCAL_TEMPLATE = fileURLToPath(
  new URL('../templates/hfc-chronic-leak-report-3520-36.xlsx', import.meta.url),
);

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function main() {
  const local = await readFile(LOCAL_TEMPLATE);
  const localHash = sha256(local);
  console.log(`local  ${localHash} (${local.length} bytes)`);

  const response = await fetch(TEMPLATE_URL, { redirect: 'follow' });
  if (!response.ok) {
    console.error(`FAILED: EPA download returned ${response.status} ${response.statusText}`);
    process.exit(1);
  }
  const remote = new Uint8Array(await response.arrayBuffer());
  const remoteHash = sha256(remote);
  const lastModified = response.headers.get('last-modified') ?? 'unknown';
  const etag = response.headers.get('etag') ?? 'unknown';
  console.log(`remote ${remoteHash} (${remote.length} bytes, last-modified ${lastModified}, etag ${etag})`);

  if (localHash !== remoteHash) {
    console.error('FAILED: EPA template changed upstream.');
    console.error(`  expected ${TEMPLATE_URL}`);
    console.error('  action: download the new revision, review the field map, re-run workbook');
    console.error('  tests, and update packages/reports/templates/PROVENANCE.md (spec §8.5 EX-6/EX-7).');
    process.exit(1);
  }
  console.log('OK: vendored template matches EPA upstream.');
}

main().catch((error) => {
  console.error(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
