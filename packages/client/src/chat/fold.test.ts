import { describe, expect, it, vi } from 'vitest';
import { isReplyOpen, replyFoldLead, replyFoldWords, setReplyOpen, subscribeReplyFold } from './fold';

const long = `The disk on web-1 is nearly full.\n\n${'Old logs take most of the space, and photos come second. '.repeat(14)}`;
const reply = { authorId: 'prn_dusty', deletedAt: null, jobResult: null, suggestions: [] };
const agent = { kind: 'agent' as const };

describe('replyFoldLead', () => {
  it('folds an agent’s long reply to its first paragraph', () => {
    expect(replyFoldLead(reply, long, agent, 'prn_john')).toBe('The disk on web-1 is nearly full.');
  });

  it('shows the person’s own words, answers to More detail and short replies whole', () => {
    expect(
      replyFoldLead({ ...reply, authorId: 'prn_john' }, long, { kind: 'person' }, 'prn_john'),
    ).toBeNull();
    expect(replyFoldLead({ ...reply, detail: true }, long, agent, 'prn_john')).toBeNull();
    expect(replyFoldLead(reply, 'Done.', agent, 'prn_john')).toBeNull();
    expect(replyFoldLead(reply, '', agent, 'prn_john')).toBeNull();
  });

  it('shows a reply that asks whole, so its question stays beside its buttons', () => {
    expect(replyFoldLead({ ...reply, suggestions: ['Yes', 'Not now'] }, long, agent, 'prn_john')).toBeNull();
    expect(replyFoldLead(reply, `${long}\n\nShall I clear the old logs?`, agent, 'prn_john')).toBeNull();
  });

  it('shows a reply that asks whole even when its question isn’t last', () => {
    const question = `Shall I clear the old logs?\n\n${long}`;
    expect(replyFoldLead({ ...reply, asks: true }, question, agent, 'prn_john')).toBeNull();
    expect(replyFoldLead(reply, question, agent, 'prn_john')).not.toBeNull();
  });
});

describe('opened folds', () => {
  it('stay open for the session and tell every place', () => {
    const seen = vi.fn();
    const stop = subscribeReplyFold(seen);
    expect(isReplyOpen('msg_1')).toBe(false);
    setReplyOpen('msg_1', true);
    setReplyOpen('msg_1', true);
    expect(isReplyOpen('msg_1')).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1);
    setReplyOpen('msg_1', false);
    expect(isReplyOpen('msg_1')).toBe(false);
    stop();
    setReplyOpen('msg_1', true);
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('replyFoldWords', () => {
  it('has the button’s words in English and Dutch', () => {
    expect(replyFoldWords('en')).toEqual({ showMore: 'Show more', showLess: 'Show less' });
    expect(replyFoldWords('nl')).toEqual({ showMore: 'Meer tonen', showLess: 'Minder tonen' });
  });
});
