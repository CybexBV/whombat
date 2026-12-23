import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setReplyOpen } from '@whombat/client';
import { dusty, mara, msg_pr482_mara_1130, PRINCIPALS, SEED_NOW } from '@whombat/fixtures';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { MessageRow } from './MessageRow';
import { principalLookup } from './model';

const lookup = principalLookup({ principals: PRINCIPALS });

const LEAD = 'The disk on web-1 was nearly full, so I cleared the old logs.';
const REST = [
  '## What changed',
  '- Removed **38 GB** of logs older than 30 days',
  '- See [the run](https://example.com/runs/41) for the list',
  '',
  'Photos still take 12 GB; they stay. '.repeat(16).trim(),
].join('\n');

function row(over: Partial<typeof msg_pr482_mara_1130> = {}, self = false, chip?: ReactNode) {
  const message = {
    ...msg_pr482_mara_1130,
    id: `msg_fold-${Math.random()}`,
    authorId: dusty.id,
    text: `${LEAD}\n\n${REST}`,
    ...over,
  };
  render(
    <MessageRow
      message={message}
      author={lookup(message.authorId)}
      lookup={lookup}
      timeZone="Europe/Amsterdam"
      now={SEED_NOW}
      self={self}
      {...(chip ? { chip } : {})}
    />,
  );
  return message;
}

describe('a long reply folds', () => {
  it('shows its lead and opens the whole text in place', async () => {
    const message = row();
    const article = document.getElementById(message.id) as HTMLElement;
    expect(within(article).getByText(LEAD)).toBeTruthy();
    expect(within(article).queryByText('What changed')).toBeNull();
    const more = within(article).getByRole('button', { name: 'Show more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await userEvent.setup().click(more);
    expect(within(article).getByText('What changed')).toBeTruthy();
    expect(within(article).getByRole('link', { name: 'the run' }).getAttribute('href')).toBe(
      'https://example.com/runs/41',
    );
    const less = within(article).getByRole('button', { name: 'Show less' });
    expect(less.getAttribute('aria-expanded')).toBe('true');
    setReplyOpen(message.id, false);
  });

  it('folds a thread’s first message with its subject chip, which stays beside the words', async () => {
    const message = row({}, false, <span data-testid="subject-chip">Looks ahead</span>);
    const article = document.getElementById(message.id) as HTMLElement;
    const chip = within(article).getByTestId('subject-chip');
    expect(chip.parentElement?.textContent).toContain(LEAD);
    expect(within(article).queryByText('What changed')).toBeNull();
    await userEvent.setup().click(within(article).getByRole('button', { name: 'Show more' }));
    expect(within(article).getByText('What changed')).toBeTruthy();
    expect(within(article).getByTestId('subject-chip').parentElement?.textContent).toContain('What changed');
    setReplyOpen(message.id, false);
  });

  it('stays whole for the person’s own words, an answer to what they asked and a short reply', () => {
    row({ authorId: mara.id }, true);
    row({ detail: true });
    row({ text: 'Done. The backup ran.' });
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(screen.getAllByText('What changed')).toHaveLength(2);
  });
});
