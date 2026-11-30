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

  it('says only what kind of change a card about the owner’s mail is', () => {
    const mail = {
      ...approval,
      keyId: 'mail.send',
      title: 'Send an email to priya@northwind.example',
      question: 'Send an email to priya@northwind.example?',
      target: 'Gmail · you@example.com',
      whatHappens: ['Send “Invoice 1042” to priya@northwind.example'],
      summary: 'Hi Priya, paid today.',
      action: {
        type: 'mail_send',
        params: {
          connectionEmail: 'you@example.com',
          to: ['priya@northwind.example'],
          cc: [],
          bcc: [],
          subject: 'Invoice 1042',
          bodyPreview: 'Hi Priya, paid today.',
          draftId: 'drf_1',
        },
      },
    } as unknown as Approval;
    const shown = eventForMember({ type: 'approval.updated', approval: mail } as RealtimeEvent);
    const text = JSON.stringify(shown);
    for (const word of ['priya', 'Invoice', 'paid today', 'drf_1', 'you@example.com'])
      expect(text, word).not.toContain(word);
    expect(shown).toMatchObject({ approval: { keyId: 'mail.send', action: { type: 'custom' } } });
  });

  it('leaves every other frame as it is', () => {
    const typing = { type: 'typing', conversationId: 'cnv_1' } as unknown as RealtimeEvent;
    expect(eventForMember(typing)).toBe(typing);
  });
});
