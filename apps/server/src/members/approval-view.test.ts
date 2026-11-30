import type { Approval, Message, RealtimeEvent } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { eventForMember } from './approval-view';

const approval = {
  id: 'apr_1',
  state: 'approved',
  action: {
    type: 'run_command',
    params: { command: 'git push --force origin main', category: 'push', target: 'main', reason: 'Ship' },
  },
  execution: {
    state: 'failed',
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    resultUrl: 'ci.example.com/run/1',
    error: 'rejected',
  },
  actionHash: 'a'.repeat(64),
} as unknown as Approval;
const message = { id: 'msg_1', card: { kind: 'approval', approval } } as unknown as Message;

describe('what a member’s devices are sent of an approval card', () => {
  it('keeps where it stands and drops the command and how its run went, live as on a read', () => {
    for (const event of [
      { type: 'message.created', message },
      { type: 'message.updated', message },
      { type: 'approval.updated', approval },
    ] as RealtimeEvent[]) {
      const shown = JSON.stringify(eventForMember(event));
      expect(shown, event.type).not.toContain('git push');
      expect(shown, event.type).not.toContain('rejected');
      expect(shown, event.type).not.toContain('ci.example.com');
      expect(shown, event.type).not.toContain('a'.repeat(64));
      expect(shown, event.type).toContain('"state":"approved"');
    }
  });

  it('leaves every other frame as it is', () => {
    const typing = { type: 'typing', conversationId: 'cnv_1' } as unknown as RealtimeEvent;
    expect(eventForMember(typing)).toBe(typing);
  });
});
