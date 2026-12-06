/**
 * *Ask {assistant} to help* at the top of To do (Whombat finance.md, “The assistant”): it starts a thread in the
 * owner's Chat with the first message in their own words, and an older box, which doesn't help this way, shows no
 * button. Facts (which call, which words' key), not sentences.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { burrow } from '@whombat/fixtures';
import { FINANCE_ASSISTANT_HELP_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { EN_FINANCE_ASSISTANT } from '../../i18n/en-finance-assistant';
import { pinMockDate } from '../../test/clock';
import { recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

function open(minor?: number) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded' });
  renderApp('/finance/todo', mockedServices(fetch, minor === undefined ? {} : { protocolMinor: minor }));
  return { calls };
}

describe('Ask the assistant to help with To do', () => {
  it('starts a thread in the owner’s Chat asking it to go through To do', async () => {
    const user = userEvent.setup();
    const { calls } = open();
    const ask = await screen.findByRole('button', { name: /^Ask .+ to help$/ });
    expect(document.querySelector('[data-finance-todo] > [data-todo-assist]')).not.toBeNull();
    await user.click(ask);
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'POST' && c.path === `/burrows/${burrow.slug}/chats`),
      ).toHaveLength(1),
    );
    const started = calls.find((c) => c.path === `/burrows/${burrow.slug}/chats`);
    expect((started?.body as { text?: string } | undefined)?.text).toBe(
      EN_FINANCE_ASSISTANT['fin.assist.first'],
    );
  });

  it('isn’t there on a box that doesn’t help this way', async () => {
    open(FINANCE_ASSISTANT_HELP_MINOR - 1);
    await screen.findByRole('region', { name: /Questions for you/ });
    expect(document.querySelector('[data-todo-assist]')).toBeNull();
  });
});
