/** Fictional supplier and figures. A previous download is still usable offline. */
const plan = {
  id: 'linden-dynamic',
  supplier: 'Linden Power',
  plan: 'Dynamisch',
  source: 'https://linden.example/dynamisch',
  checked: '2026-12-20',
  from: '2026-10-01',
  until: null,
  settlement: 'choose',
  importFee: 0.0121,
  importVatIncluded: true,
  exportRule: 'linear',
  exportMarketFactor: 1,
  exportMarkup: 0,
  exportFee: 0.01,
  exportVat: 'none',
} as const;
const tax = {
  from: '2026-01-01',
  until: '2026-12-31',
  energyTaxPerKwh: 0.1,
  vatPercent: 21,
  throughKwh: 10000,
  source: 'https://taxes.example/electricity',
  checked: '2026-12-20',
} as const;
const selection = {
  effectiveFrom: '2026-12-21',
  revision: 3,
  plan,
  tax,
  settlement: 'hour',
  autoTax: false,
  overrides: { exportFeePerKwh: 0.005 },
} as const;

export const ENERGY_PROVIDER_CALL_EXAMPLES = {
  'energy.providers': {
    input: { day: '2026-12-21' },
    output: {
      day: '2026-12-21',
      status: 'offline',
      revision: 3,
      fetchedAt: '2026-12-20T14:00:00Z',
      plans: [plan],
      taxes: [tax, { ...tax, from: '2027-01-01', until: '2027-12-31', energyTaxPerKwh: 0.09 }],
      next: null,
      selection,
      appliedTax: tax,
    },
  },
  'energy.provider.set': {
    input: { confirmed: true, selection },
    output: { selection },
  },
} as const;

export const ENERGY_PROVIDER_REFUSED = [
  {
    call: 'energy.providers',
    input: { supplier: plan.id },
    why: 'a read asks for the same list for everyone',
  },
  { call: 'energy.provider.set', input: { selection }, why: 'saving requires confirmation' },
  {
    call: 'energy.provider.set',
    input: { confirmed: true, selection: { ...selection, effectiveFrom: '2027-01-01' } },
    why: 'this tax period ends on 31 December',
  },
  {
    call: 'energy.provider.set',
    input: { confirmed: true, selection: { ...selection, plan: { ...plan, importFee: null } } },
    why: 'a listing with an unknown import fee needs manual entry',
  },
] as const;
