/** Contracts 0.119.0: `chats.clear` and the `chat.cleared` frame (CT-990, CT-991). */
import { describe, expect, it } from 'vitest';
import { ClearChatBody } from './home.js';
import { REALTIME_EVENT_TOPICS, RealtimeEvent } from './realtime.js';

describe('chats.clear (CT-990)', () => {
  it('clears Chat unless another room is named', () => {
    expect(ClearChatBody.parse({})).toEqual({ room: 'chat' });
    expect(ClearChatBody.parse({ room: 'feedback' })).toEqual({ room: 'feedback' });
    expect(() => ClearChatBody.parse({ room: 'task' })).toThrow();
  });
});

describe('chat.cleared (CT-991)', () => {
  it('reaches only the room’s person', () => {
    const frame = {
      type: 'chat.cleared',
      conversationId: 'cnv_abcdefghijkl',
      room: 'feedback',
      clearedAt: '2026-10-21T20:00:00.000Z',
    };
    expect(RealtimeEvent.parse(frame)).toEqual(frame);
    expect(REALTIME_EVENT_TOPICS['chat.cleared']).toEqual(['me']);
  });
});
