import { render, screen } from '@testing-library/react';
import type { Message } from '@whombat/core';
import { at, dusty, mara, msg_pr482_mara_1130, PRINCIPALS, SEED_NOW } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { principalLookup } from './model';
import { ThreadView } from './ThreadView';

const lookup = principalLookup({ principals: PRINCIPALS });
const TZ = 'Europe/Amsterdam';

const message = (id: string, createdAt: string, authorId = mara.id): Message => ({
  ...msg_pr482_mara_1130,
  id,
  createdAt,
  authorId,
  reactions: [],
  replyCount: 0,
});

function thread(messages: Message[], newFrom: string | null = null) {
  render(
    <ThreadView
      messages={messages}
      where="Chat"
      topic={null}
      lookup={lookup}
      timeZone={TZ}
      now={SEED_NOW.getTime()}
      onClose={() => {}}
      draft=""
      onDraftChange={() => {}}
      onSend={() => {}}
      newFrom={newFrom}
    />,
  );
}

const separators = () => screen.queryAllByRole('separator').map((line) => line.getAttribute('aria-label'));

describe('day lines in a thread', () => {
  it('puts the day above the first message of each day when the thread runs over two days', () => {
    thread(
      [
        { ...message('root', at('16:00', -1)), replyCount: 2 },
        message('reply-1', at('09:05'), dusty.id),
        message('reply-2', at('09:10')),
      ],
      'reply-1',
    );
    const lines = separators();
    const yesterday = lines.findIndex((label) => label?.startsWith('Yesterday'));
    const today = lines.findIndex((label) => label?.startsWith('Today'));
    expect(yesterday).toBeGreaterThanOrEqual(0);
    expect(today).toBeGreaterThan(yesterday);
    // Today's line comes before the “New” line on the same reply.
    expect(lines.indexOf('New')).toBe(today + 1);
  });

  it('has no day line in a thread of one day', () => {
    thread([{ ...message('root', at('08:00')), replyCount: 1 }, message('reply-1', at('09:05'), dusty.id)]);
    expect(
      separators().filter((label) => label?.startsWith('Today') || label?.startsWith('Yesterday')),
    ).toEqual([]);
  });
});
