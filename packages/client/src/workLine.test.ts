import type { Handoff } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { threadWorkLine } from './workLine';

const NOW = Date.parse('2026-11-07T10:00:00Z');
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

const handoff = (over: Partial<Handoff> = {}): Handoff => ({
  id: 't3:1',
  to: 't3code',
  conversationId: 'conv_1' as never,
  rootId: 'msg_1' as never,
  agentId: 'a_1' as never,
  title: 'Dusty - Fix the empty backup page',
  state: 'working',
  since: at(6),
  endedAt: null,
  outcome: null,
  steps: [{ text: 'Running the tests', detail: null, done: false }],
  asks: null,
  pullRequests: [],
  program: null,
  url: null,
  ...over,
});

describe('threadWorkLine', () => {
  it('says what T3 Code does now, with a sweep and a clock', () => {
    const line = threadWorkLine([handoff()], NOW);
    expect(line).toMatchObject({ who: 'T3 Code', tone: 'live', moving: true });
    expect(line?.text).toBe('running the tests');
    expect(line?.since).toBe(NOW - 6 * 60_000);
    expect(line?.spoken).toContain('6 minutes');
  });

  it('a permission T3 Code waits for comes first, without a clock', () => {
    const line = threadWorkLine([handoff(), handoff({ id: 't3:2', state: 'needs_ok' })], NOW);
    expect(line).toMatchObject({ tone: 'warn', since: null, moving: false });
  });

  it('says it in Dutch for a Dutch page', () => {
    expect(threadWorkLine([handoff({ state: 'needs_ok' })], NOW, 'nl-NL')?.text).toBe(
      'wacht op jouw akkoord',
    );
    expect(threadWorkLine([handoff()], NOW, 'nl-NL')?.spoken).toContain('6 minuten');
  });

  it('nothing going on: no line', () => {
    expect(threadWorkLine([handoff({ state: 'ended', outcome: 'completed' })], NOW)).toBeNull();
    expect(threadWorkLine([], NOW)).toBeNull();
  });
});
