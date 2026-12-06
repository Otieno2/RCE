import { z } from 'zod';

export const mutationEnvelopeSchema = z.object({
  client_mutation_id: z.string().uuid(),
  type: z.enum([
    'create_event',
    'create_appliance',
    'update_appliance',
    'create_charge_revision',
    'register_file',
    'acknowledge_notification',
  ]),
  payload: z.unknown(),
  device_id: z.string().uuid(),
  client_created_at: z.string(),
  schema_version: z.number().int().positive(),
});

export type MutationEnvelope = z.infer<typeof mutationEnvelopeSchema>;

export const mutationAckSchema = z.discriminatedUnion('result', [
  z.object({ result: z.literal('accepted') }),
  z.object({
    result: z.literal('accepted_with_warnings'),
    warnings: z.array(z.string()),
  }),
  z.object({
    result: z.literal('rejected'),
    code: z.string(),
    message: z.string(),
  }),
]);

export type MutationAck = z.infer<typeof mutationAckSchema>;
