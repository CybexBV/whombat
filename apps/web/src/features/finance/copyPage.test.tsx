/**
 * A copy's page (Whombat finance.md, “Dossiers, routing and questions”): it says it is kept as a copy and links to the
 * other one, never asks which business it is for (it is in its invoice's business until it is reopened), and offers
 * *Not a duplicate* and *Reopen* only where the box takes them: not for one supplier, kind and number while the other
 * one is live.
 */
import { waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDossier } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

vi.mock('../messaging/pdf', () => ({
  openPdf: async () => {
    throw new Error('No PDF drawing in tests.');
  },
}));

const COPY = 'fds_fxacme';
const ORIGINAL = 'fds_original';

/**
 * Opens the seeded document as a copy Finance settled, waiting for a business, of an original in `status`; `'fails'`
 * when the original can't be loaded, `'none'` when the copy points to no original.
 */
function openCopy(original: FinanceDossier['status'] | 'fails' | 'none') {
  const { fetch } = recordingWorld({ finance: 'seeded' }, async (call, res) => {
    if (call.method !== 'GET' || !call.path.includes(`/dossiers/${COPY}`)) return res;
    const data = (await res.clone().json()) as { dossier: FinanceDossier };
    const copy: FinanceDossier = {
      ...data.dossier,
      status: 'duplicate',
      administrationId: null,
      routing: null,
      duplicateOf: original === 'none' ? null : ORIGINAL,
      // One supplier for both, as the box knows it: only then does it compare their numbers.
      counterpartyId: data.dossier.counterpartyId ?? 'fcp_fxacme',
      proposalId: null,
      questions: [],
    };
    return jsonAnswer({ ...data, dossier: copy });
  });
  // The original answers with the same document under its own id.
  const withOriginal: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes(`/dossiers/${ORIGINAL}`)) {
      if (original === 'fails') return new Response('{}', { status: 500 });
      const res = await fetch(url.replace(ORIGINAL, COPY), init);
      const data = (await res.json()) as { dossier: FinanceDossier };
      return jsonAnswer({
        ...data,
        dossier: {
          ...data.dossier,
          id: ORIGINAL,
          status: original as FinanceDossier['status'],
          duplicateOf: null,
          questions: [],
        },
      });
    }
    return fetch(input, init);
  };
  renderApp(`/finance/documents/${COPY}`, mockedServices(withOriginal));
}

async function choices(): Promise<string[]> {
  const user = userEvent.setup();
  const more = await waitFor(() => {
    const button = document.querySelector(
      '[data-finance-dossier] [aria-haspopup="menu"]',
    ) as HTMLButtonElement | null;
    expect(button).toBeTruthy();
    return button as HTMLButtonElement;
  });
  await user.click(more);
  const offered = [...document.querySelectorAll('[data-choice]')].map(
    (c) => c.getAttribute('data-choice') ?? '',
  );
  // The menu always offers something for a copy: what it is (Not an invoice, Same as another).
  expect(offered).toContain('not_invoice');
  return offered;
}

describe('a copy’s page', () => {
  it('links to the other one and never asks which business it is for', async () => {
    openCopy('ready');
    await waitFor(() => expect(document.querySelector('[data-copy-kept]')).toBeTruthy());
    expect(document.querySelector('[data-finance-ask]')).toBeNull();
    expect(document.querySelector('[data-finance-business]')).toBeNull();
    expect(document.querySelector(`a[href*="${ORIGINAL}"]`)).toBeTruthy();
  });

  it('offers neither Not a duplicate nor Reopen for one kind and number while the other is live', async () => {
    openCopy('ready');
    await waitFor(() => expect(document.querySelector('[data-copy-kept]')).toBeTruthy());
    const offered = await choices();
    expect(offered).not.toContain('not_duplicate');
    expect(offered).not.toContain('reopen');
  });

  it('says it is a copy and offers them, without a link, when the other one can’t be loaded', async () => {
    openCopy('fails');
    await waitFor(() => expect(document.querySelector('[data-copy-kept]')).toBeTruthy());
    expect(document.querySelector(`a[href*="${ORIGINAL}"]`)).toBeNull();
    const offered = await choices();
    expect(offered).toContain('not_duplicate');
    expect(offered).toContain('reopen');
  });

  it('offers Reopen when it points to no other one', async () => {
    openCopy('none');
    await waitFor(() => expect(document.querySelector('[data-copy-kept]')).toBeTruthy());
    expect(await choices()).toContain('reopen');
  });

  it('offers them once the other one is no invoice of its own', async () => {
    openCopy('not_invoice');
    await waitFor(() => expect(document.querySelector('[data-copy-kept]')).toBeTruthy());
    const offered = await choices();
    expect(offered).toContain('not_duplicate');
    expect(offered).toContain('reopen');
  });
});
