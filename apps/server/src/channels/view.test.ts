import type { ChatThread } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { toChannelThread } from './view';

const thread = {
  conversationId: 'cnv_team',
  room: 'chat',
  rootId: 'msg_root',
  authorId: 'prn_mara',
  text: 'Release notes',
  createdAt: '2026-11-29T10:00:00.000Z',
  replyCount: 2,
  lastAt: '2026-11-29T11:00:00.000Z',
  working: false,
  runtime: null,
  settled: null,
  waiting: false,
  repo: { fullName: 'acme/site', name: 'site', iconUrl: 'https://example.com/icon.png' },
} as unknown as ChatThread;

describe('a channel’s thread as people see it', () => {
  it('keeps the repository’s picture for the owner, and only its name for a member', () => {
    expect(toChannelThread(thread, { role: 'owner', access: null }).repo).toEqual(thread.repo);
    const member = toChannelThread(thread, { role: 'member', access: 'ask', admin: false });
    expect(member.repo).toEqual({ fullName: 'acme/site', name: 'site' });
    expect(member).not.toHaveProperty('room');
  });
});
