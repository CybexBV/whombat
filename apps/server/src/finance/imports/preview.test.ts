import { describe, expect, it } from 'vitest';
import type { Db } from '../../db/client';
import type { AdministrationRow } from '../views';
import { changedRunAt, saidChanged } from './apply';
import { previewImport } from './preview';
import { shownProblems } from './work';

// Each amount fits in a cent count, but two of them add up past what one holds exactly.
const HUGE = '60.000.000.000.000,00';
const admin = {
  id: 'fad_test',
  burrowId: 'bur_test',
  startDate: '2027-01-01',
  baseCurrency: 'EUR',
} as AdministrationRow;
// The files are refused while they are read, before anything is looked up.
const noDb = {} as Db;

describe('an import’s preview', () => {
  it('calls a file whose amounts add up past what cents can hold unreadable, not a failed request', async () => {
    const files = {
      opening_csv: `Rekening;Omschrijving;Debet;Credit\n0100;Inventaris;${HUGE};\n1100;Bank;${HUGE};\n0500;Eigen vermogen;;1,00\n`,
      payroll_csv: `Run;Periode;Rekening;Omschrijving;Debet;Credit;Werknemer\nLR1;2027-01;4000;Brutolonen;${HUGE};;\nLR1;2027-01;4010;Werkgeverslasten;${HUGE};;\n`,
    } as const;
    for (const [kind, text] of Object.entries(files)) {
      const preview = await previewImport(noDb, {
        burrowId: admin.burrowId,
        admin,
        kind: kind as keyof typeof files,
        target: 'books',
        documentId: 'fdc_test',
        bytes: Buffer.from(text),
        period: null,
        importId: null,
      });
      expect(preview.preview.problems, kind).toContainEqual({
        code: 'unreadable',
        at: 'amounts',
        blocking: true,
      });
    }
  });
});

describe('what a preview shows', () => {
  const warn = (at: string) => ({ code: 'before_start' as const, at, blocking: false });
  const changed = (ref: string) => ({ code: 'duplicate' as const, at: changedRunAt(ref), blocking: false });
  const block = { code: 'missing_field' as const, at: 'payroll accounts', blocking: true };

  it('puts the blocking problems first, then the ones running it relies on, then the rest', () => {
    const routine = Array.from({ length: 250 }, (_, i) => warn(`run R${i}`));
    const shown = shownProblems([...routine, block], [changed('LR-1')]);
    expect(shown).toHaveLength(200);
    expect(shown.slice(0, 3)).toEqual([block, changed('LR-1'), warn('run R0')]);
  });

  it('counts as said only the changed runs the list shows', () => {
    const said = Array.from({ length: 201 }, (_, i) => changed(`LR${i}`));
    const refs = said.map((p) => (p.at ?? '').replace(/^run (.*) changed$/, '$1'));
    const shown = shownProblems([], said);
    expect(saidChanged(refs, shown)).toEqual(refs.slice(0, 200));
    // A blocking problem with the same words names nothing as said.
    expect(saidChanged(['LR0'], [{ ...changed('LR0'), blocking: true }])).toEqual([]);
  });
});
