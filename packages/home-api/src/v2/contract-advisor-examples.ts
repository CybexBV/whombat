/** Fictional one-day quotes. Neither supplier charges a fixed fee in this example. */
const bill = {
  imported: 10,
  exported: 0,
  supply: 2,
  tax: 1,
  vat: 0.63,
  exportCredit: 0,
  exportCharge: 0,
  monthly: 0,
  bonus: 0,
  total: 3.63,
};
export const CONTRACT_ADVISOR_CALL_EXAMPLES = {
  'energy.advisor': {
    input: {
      from: '2026-12-20',
      until: '2026-12-20',
      priorImport: 3000,
      offers: [
        { terms: { kind: 'fixed', name: 'Linden Power', supply: 0.2 }, monthly: 0, bonus: { amount: 0 } },
        { terms: { kind: 'fixed', name: 'Havenstroom', supply: 0.1 }, monthly: 0, bonus: { amount: 0 } },
      ],
    },
    output: {
      from: '2026-12-20',
      until: '2026-12-20',
      expected: 96,
      measured: 96,
      priced: 0,
      unconfirmedBand: false,
      results: [
        { name: 'Linden Power', measured: { bill, issues: [] } },
        {
          name: 'Havenstroom',
          measured: { bill: { ...bill, supply: 1, vat: 0.42, total: 2.42 }, issues: [] },
        },
      ],
    },
  },
} as const;
