import type { MessagePage } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { RICH_MESSAGES, RICH_ROOM, withRichMessages } from './rich';

describe('rich messages in the demo world (AP-329)', () => {
  it('adds them to PR #482’s room only, once, in time order, by the agent', () => {
    const page = { messages: [], before: null, hasMore: false } as unknown as MessagePage;
    const room = withRichMessages(RICH_ROOM, page);
    expect(room.messages.map((m) => m.id)).toEqual(RICH_MESSAGES.map((m) => m.id));
    expect(new Set(room.messages.map((m) => m.authorId))).toEqual(new Set(['prn_dusty']));
    expect(withRichMessages(RICH_ROOM, room).messages).toHaveLength(RICH_MESSAGES.length);
    expect(withRichMessages('cnv_dm-dusty', page)).toBe(page);
  });
});
