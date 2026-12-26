/** Private, read-only replay. Amounts in EUR, power in kW and energy in kWh. */
import { z } from 'zod';
import { Day, Name } from '../common.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { EnergyContract } from './energy-prices.js';
import { EnergyProviderPlan } from './energy-providers.js';

export const HOME_CONTRACT_ADVISOR_MINOR = 67;
const power = z.number().min(0.001).max(1000);
const kwh = z.number().nonnegative().max(1_000_000);
const charge = z.number().nonnegative().max(100_000);
const rate = EnergyContract.shape.importMarkupPerKwh;

// Current offers replayed against past volumes and prices. Never write these terms to settings.
const Offer = z.strictObject({
  terms: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('catalogue'),
      id: EnergyProviderPlan.shape.id,
      revision: z.int().nonnegative(),
      settlement: EnergyContract.shape.settlement,
      // Supply markup before VAT only for a plan without a published fee.
      markup: rate.optional(),
    }),
    z.strictObject({ kind: z.literal('fixed'), name: Name, supply: rate }),
  ]),
  // Monthly subscription and actual conditional payment due in this window, VAT included.
  monthly: charge.optional(),
  bonus: z.strictObject({ amount: charge, eligible: z.boolean().optional() }).optional(),
  // Fixed and manually priced exports: gross credit and charge including applicable VAT.
  exportCredit: rate.optional(),
  exportCharge: rate.nonnegative().optional(),
});

export const ContractAdvisorInput = z
  .strictObject({
    from: Day.refine((day) => day >= '2000-01-01'),
    until: Day,
    offers: z.array(Offer).min(2).max(6),
    // Year-to-date gross meter counters before the first day of this replay.
    priorImport: kwh.optional(),
    priorExport: kwh.optional(),
    solarOnly: z.boolean().optional(),
    battery: z.strictObject({ capacity: power, power, efficiency: z.number().min(0.01).max(100) }).optional(),
    ev: z
      .strictObject({
        daily: power,
        power,
        startHour: z.int().min(0).max(23),
        endHour: z.int().min(1).max(24),
      })
      .refine((e) => e.startHour < e.endHour)
      .optional(),
  })
  .refine((i) => i.from <= i.until && i.from.slice(0, 4) === i.until.slice(0, 4), { path: ['until'] })
  .refine((i) => !i.from.endsWith('-01-01') || (!i.priorImport && !i.priorExport), { path: ['priorImport'] });
export type ContractAdvisorInput = z.infer<typeof ContractAdvisorInput>;

const Issue = z.enum([
  'meter',
  'prices',
  'tax',
  'band',
  'offer',
  'markup',
  'export',
  'monthly',
  'bonus',
  'solar',
  'window',
]);
export type ContractAdvisorIssue = z.infer<typeof Issue>;
const Bill = z.strictObject({
  imported: z.number().nonnegative(),
  exported: z.number().nonnegative(),
  supply: z.number(),
  tax: z.number(),
  vat: z.number(),
  exportCredit: z.number(),
  exportCharge: z.number().nonnegative(),
  monthly: z.number().nonnegative(),
  bonus: charge,
  total: z.number(),
});
export type ContractAdvisorBill = z.infer<typeof Bill>;
const Scenario = z
  .strictObject({
    bill: Bill.nullable(),
    issues: z.array(Issue).max(Issue.options.length),
  })
  .refine((s) => (s.bill === null) === s.issues.length > 0);
const Result = z.strictObject({
  name: z.string().min(1).max(130),
  measured: Scenario,
  battery: Scenario.optional(),
  batteryGrid: Scenario.optional(),
  evImmediate: Scenario.optional(),
  evSmart: Scenario.optional(),
});
export const ContractAdvisorOutput = z
  .strictObject({
    from: Day.refine((day) => day >= '2000-01-01'),
    until: Day,
    expected: z
      .int()
      .positive()
      .max(366 * 100),
    measured: z.int().nonnegative(),
    priced: z.int().nonnegative(),
    // A missing opening counter makes tax-band coverage provisional.
    unconfirmedBand: z.boolean(),
    // Input order, so equal supplier names can never change the comparison baseline.
    results: z.array(Result).min(2).max(6),
  })
  .refine((o) => o.measured <= o.expected && o.priced <= o.expected);
export type ContractAdvisorOutput = z.infer<typeof ContractAdvisorOutput>;

export const CONTRACT_ADVISOR_CALL_SPECS = {
  'energy.advisor': {
    ...read(ContractAdvisorInput, ContractAdvisorOutput),
    need: 'admin',
    since: HOME_CONTRACT_ADVISOR_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
