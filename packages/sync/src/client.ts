export interface SyncClient {
  pull(cursor: string | null): Promise<{ cursor: string; batches: number }>;
  push(mutations: unknown[]): Promise<{ acks: unknown[] }>;
}

export const SYNC_DOWNSTREAM_BUDGET_BYTES = 25 * 1024 * 1024;
export const SYNC_TRAILING_MONTHS = 24;
export const MUTATION_TYPES = [
  'create_event',
  'create_appliance',
  'update_appliance',
  'create_charge_revision',
  'register_file',
  'acknowledge_notification',
] as const;
