/** Link Backup's card on the account page: its state is read once, by its line, not again by the dot beside it. */
import { render, screen } from '@testing-library/react';
import { type LinkBackupAccount, linkBackupView } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import { LinkBackupCard } from './LinkBackupCard';

const backup: LinkBackupAccount = {
  available: true,
  state: 'off',
  since: null,
  termsVersion: null,
  quotaBytes: 50_000_000_000,
  usedBytes: 0,
  trashBytes: 0,
  deleteAt: null,
  spaces: [],
};

describe('Link Backup’s card', () => {
  it('says its state once to a screen reader: the dot beside the line is hidden', async () => {
    const line = linkBackupView(backup, { locale: 'en', linkRuns: true })?.line ?? '';
    render(<LinkBackupCard load={async () => backup} set={async () => backup} linkRuns />);
    // The size's no-break space reads as a space, as Testing Library reads the page.
    const shown = await screen.findByText(line.replace(/\s+/g, ' '));
    expect(screen.queryByRole('img', { name: line })).toBeNull();
    expect(shown.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });
});
