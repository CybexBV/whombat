import {
  Approval,
  type ApprovalAction,
  actionCopy,
  type KeyId,
  type Message,
  type RealtimeEvent,
} from '@whombat/core';
import { deployApproval } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { approvalForMember, eventForMember } from './approval-view';

/**
 * A card with its copy written as the server writes it (`approvals/create.ts`): title, question and target from the
 * action, WHAT HAPPENS starting with what actually runs, then the requester's own lines, and the summary likewise.
 */
function card(
  keyId: KeyId,
  action: ApprovalAction,
  extra: { whatHappens?: string[]; summary?: string } = {},
) {
  const copy = actionCopy(action);
  return Approval.parse(
    deployApproval({
      keyId,
      action,
      title: copy.title,
      question: copy.question,
      target: copy.target,
      whatHappens: [copy.runs, ...(extra.whatHappens ?? [])],
      summary: [`${copy.runs}.`, extra.summary ?? ''].filter(Boolean).join(' '),
      explainer: 'Dusty holds a key that only turns when a person approves.',
      state: 'approved',
      execution: {
        state: 'failed',
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        resultUrl: 'ci.example.com/run/1',
        error: 'rejected',
      },
      actionHash: 'a'.repeat(64),
    }),
  );
}

const command = card('deploy.production', {
  type: 'run_command',
  params: { command: 'git push --force origin main', category: 'push_main', target: 'main', reason: 'Ship' },
});

/** What a member's devices get of `approval`, live and on a read, as text: both must leave out the same. */
function shownToMember(approval: Approval): string[] {
  const message = { id: 'msg_1', card: { kind: 'approval', approval } } as unknown as Message;
  return [
    { type: 'message.created', message },
    { type: 'message.updated', message },
    { type: 'approval.updated', approval },
  ].map((event) => JSON.stringify(eventForMember(event as RealtimeEvent)));
}

describe('what a member’s devices are sent of an approval card', () => {
  it('keeps where a command card stands and drops the command wherever the card says it, live as on a read', () => {
    // The card as made really names the command in what happens and the summary, not only in the action.
    expect(JSON.stringify([command.whatHappens, command.summary])).toContain('git push');
    for (const shown of shownToMember(command)) {
      for (const word of ['git push', 'Ship', 'rejected', 'ci.example.com', 'a'.repeat(64)])
        expect(shown, word).not.toContain(word);
      expect(shown).toContain('"state":"approved"');
    }
    // What it is about stays: the kind of command and where it runs.
    const member = approvalForMember(command);
    expect(member).toMatchObject({ title: command.title, target: command.target });
    expect(member.action).toMatchObject({
      type: 'run_command',
      params: { category: 'push_main', target: 'main' },
    });
  });

  it('leaves out what every kind of card would do or say, and still fits the contract', () => {
    const cards = [
      command,
      card(
        'deploy.production',
        { type: 'deploy', params: { environment: 'production', service: 'web', ref: 'main', sha: null } },
        { whatHappens: ['Then run the migration secret-step'], summary: 'Secret plan.' },
      ),
      card('messages.external', {
        type: 'message_external',
        params: { to: 'ops@example.com', subject: 'Outage notes', body: 'The private words' },
      }),
      card('refunds.issue', {
        type: 'refund',
        params: { accountId: 'acct_1', amountCents: 500, currency: 'EUR', reason: 'Private reason' },
      }),
      card('settings.change', {
        type: 'custom',
        params: {
          name: 'report_to_whombat_team',
          keyId: 'settings.change',
          data: { text: 'The draft report words', draftId: 'draft_secret_1' },
        },
      }),
      {
        ...card('connections.write', {
          type: 'connection_call',
          params: {
            connectionId: 'con_ha',
            handle: 'homeassistant',
            tool: 'HassTurnOn',
            toolHash: 'b'.repeat(64),
          },
        }),
        connection: {
          label: 'Home',
          catalogId: 'homeassistant',
          argumentsPreview: '{"entity":"lock.private"}',
        },
      },
    ];
    for (const approval of cards) {
      const member = approvalForMember(approval);
      expect(() => Approval.parse(member), approval.action.type).not.toThrow();
      expect(member, approval.action.type).toMatchObject({ whatHappens: [], summary: '', explainer: '' });
      const text = JSON.stringify(member);
      for (const word of [
        'secret-step',
        'Secret plan',
        'private words',
        'Private reason',
        'draft',
        'lock.private',
      ])
        expect(text, `${approval.action.type}: ${word}`).not.toContain(word);
    }
  });

  it('keeps which automation asks', () => {
    const asks = card('settings.change', {
      type: 'custom',
      params: { name: 'continue “Tidy”', keyId: 'settings.change', data: { automationId: 'aut_1', x: 1 } },
    });
    expect(approvalForMember(asks).action).toMatchObject({ params: { data: { automationId: 'aut_1' } } });
    expect(JSON.stringify(approvalForMember(asks).action)).not.toContain('"x"');
  });

  it('says only what kind of change a card about the owner’s mail is', () => {
    const mail = card(
      'mail.send',
      {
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
      { summary: 'Hi Priya, paid today.' },
    );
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
