import { describe, expect, it } from 'vitest';
import { actionCopy, approvalCopy } from '../approvals/copy.js';
import { api } from '../contracts/index.js';
import { describeAction } from '../keys/actions.js';
import { ConnectionCallAction } from './approval.js';
import { conversationLink } from './conversation.js';
import { ConversationLink, LinkRef, linkPath } from './links.js';

describe('contracts 0.80.1', () => {
  it('links a task chat to the chat itself, not the default DM (CT-348)', () => {
    const chat = { kind: 'dm' as const, slug: 'dm-1', prNumber: null, id: 'cnv_chat1' };
    expect(conversationLink({ ...chat, chat: { title: 'Heat pump' } })).toEqual({
      type: 'chat',
      id: 'cnv_chat1',
    });
    expect(conversationLink({ ...chat, chat: null })).toEqual({ type: 'dm' });
    expect(linkPath('home', { type: 'chat', id: 'cnv_chat1' })).toBe('/home/chats/cnv_chat1');
    const message = LinkRef.parse({
      type: 'message',
      in: { type: 'chat', id: 'cnv_chat1' },
      messageId: 'msg_1',
    });
    expect(linkPath('home', message)).toBe('/home/chats/cnv_chat1#msg_1');
    expect(ConversationLink.safeParse({ type: 'chat' }).success).toBe(false);
  });

  it('says a Servers call in the server’s words on the approval (CT-347)', () => {
    const action = ConnectionCallAction.parse({
      type: 'connection_call',
      params: {
        connectionId: 'con_servers',
        handle: 'servers',
        tool: 'guest_power',
        toolHash: 'a'.repeat(64),
        words: 'restart web on pve-02',
      },
    });
    const copy = actionCopy(action);
    expect(copy.title).toBe('Restart web on pve-02');
    expect(copy.question).toBe('Restart web on pve-02?');
    expect(describeAction(action)).toBe('restart web on pve-02');
    expect(
      approvalCopy({ action, title: copy.title, question: copy.question, target: copy.target }).matchesStored,
    ).toBe(true);
    const { words: _, ...generic } = action.params;
    expect(actionCopy({ ...action, params: generic }).title).toBe('Use guest_power on servers');
  });

  it('acknowledges a Watch item and ignores a Needs you item, and takes that back (CT-349, CT-352)', () => {
    expect(api.watch.acknowledge.body?.parse({ ref: { kind: 'alert', id: 'a1' } })).toEqual({
      ref: { kind: 'alert', id: 'a1' },
      acknowledged: true,
    });
    expect(api.needsYou.ignore.body?.parse({ ref: { kind: 'approval', id: '12' } })).toEqual({
      ref: { kind: 'approval', id: '12' },
      ignored: true,
    });
    expect(
      api.needsYou.ignore.response.parse({ ref: { kind: 'approval', id: '12' }, ignored: false }).ignored,
    ).toBe(false);
  });
});
