/** What Dusty did, from the Whombat's own list: each settle says why, each message what it asked. */
import { QueryClient } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CodeDustyDid, CodeSettleLine } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import { SettleLine } from './SettleLine';

const at = new Date().toISOString();
const entry = { codeProjectId: null, at };
const did: CodeDustyDid[] = [
  { ...entry, kind: 'settled', threadId: 't1', title: 'Widget spacing', origin: 'person', why: 'finished' },
  { ...entry, kind: 'sent', threadId: 't2', title: 'Chat speed', intent: 'person_words' },
  { ...entry, kind: 'taken_back', threadId: 't3', title: 'Android push' },
];
const settle: CodeSettleLine = { today: 1, log: [], did, quiet: [], listOnly: false };

describe('What Dusty did', () => {
  it('says why each thread was settled', async () => {
    const user = userEvent.setup();
    render(
      <Providers
        services={createAppServices({
          fixtures: { codeProjects: true },
          queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
        })}
      >
        <SettleLine burrow={burrow.slug} settle={settle} timeZone="Europe/Amsterdam" />
      </Providers>,
    );
    await user.click(screen.getByRole('button', { name: /^What .* did$/ }));
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('Widget spacing');
    expect(rows[0]).toContain('its work finished');
    expect(rows[1]).toContain('your words');
    expect(rows[2]).toContain('back to you');
  });
});
