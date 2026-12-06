import { z } from 'zod';

export const kgPerLbFactor = 0.45359237;
export const lbPerKg = 2.2046;

export type WeightUnit = 'lb' | 'oz' | 'kg';

export function toLbs(value: number, unit: WeightUnit): number {
  switch (unit) {
    case 'lb':
      return value;
    case 'oz':
      return value / 16;
    case 'kg':
      return value * lbPerKg;
  }
}

export const quantityInputSchema = z.object({
  value: z.number(),
  unit: z.enum(['lb', 'oz', 'kg']),
});

export type QuantityInput = z.infer<typeof quantityInputSchema>;
