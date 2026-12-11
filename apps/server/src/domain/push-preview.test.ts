import { PushPreview } from '@whombat/control-contracts/device';
import { plainMessageText } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  buildPushPreview,
  GENERIC_PUSH_TEXT,
  genericPushText,
  notificationPushTitle,
  previewBody,
  withoutCodeBlocks,
} from './push-preview';

const codePoints = (s: string) => [...s].length;

describe('titles (NT-14)', () => {
  it('says who and where', () => {
    expect(notificationPushTitle('mention', 'Dusty', '#general')).toBe('Dusty mentioned you in #general');
    expect(notificationPushTitle('reply', 'Dusty', '#general')).toBe('Dusty replied in #general');
    expect(notificationPushTitle('direct', 'Mara', 'Direct')).toBe('Mara · Direct');
    expect(notificationPushTitle('message', 'Joris', '#general')).toBe('Joris · #general');
    expect(notificationPushTitle('agent_update', 'Dusty', 'Direct', undefined, true)).toBe('Dusty');
    expect(notificationPushTitle('agent_update', 'Dusty', '#general')).toBe('Dusty · #general');
    expect(notificationPushTitle('needs_you', 'Dusty', '#ops')).toBe('Needs you · #ops');
  });

  it('builds a valid preview from any name and text', () => {
    expect(
      buildPushPreview({ kind: 'mention', actor: 'Dusty', where: '#general', text: 'Can you\nlook?' }),
    ).toEqual({ title: 'Dusty mentioned you in #general', body: 'Can you look?' });
    const long = buildPushPreview({
      kind: 'reply',
      actor: 'B'.repeat(100),
      where: `#${'c'.repeat(100)}`,
      text: '中'.repeat(500),
    });
    expect(PushPreview.safeParse(long).success).toBe(true);
    expect(codePoints(long.title)).toBe(80);
    expect(
      buildPushPreview({ kind: 'agent_update', actor: ' ', where: 'Direct', direct: true, text: '' }),
    ).toEqual({
      title: 'Whombat',
      body: '',
    });
  });

  it('previews off: the phone’s generic words', () => {
    expect(genericPushText('mention')).toBe('Someone mentioned you');
    expect(genericPushText('agent_update')).toBe(GENERIC_PUSH_TEXT.message);
    expect(genericPushText('needs_you')).toBe('Something is waiting for your approval');
  });
});

describe('withoutCodeBlocks (NT-14)', () => {
  it('replaces fenced blocks with “(code)”', () => {
    const text = 'The fix:\n\n```ts\nconst secret = 42;\n```\n\nWorks now.';
    expect(withoutCodeBlocks(text)).toBe('The fix:\n\n(code)\n\nWorks now.');
    expect(previewBody(plainMessageText(withoutCodeBlocks(text)))).toBe('The fix: (code) Works now.');
  });

  it('handles tildes, longer fences, indentation and an unclosed block', () => {
    expect(withoutCodeBlocks('a\n~~~\nx\n~~~\nb')).toBe('a\n(code)\nb');
    expect(withoutCodeBlocks('````\n```\nstill code\n````\nafter')).toBe('(code)\nafter');
    expect(withoutCodeBlocks('  ```sh\nrm -rf /\n  ```')).toBe('(code)');
    expect(withoutCodeBlocks('start\n```\nnever closed\nsecret')).toBe('start\n(code)');
    // A backtick fence's info string has no backtick: inline code, not a fence.
    expect(withoutCodeBlocks('```inline``` stays')).toBe('```inline``` stays');
    expect(withoutCodeBlocks('no code `here`')).toBe('no code `here`');
  });
});
