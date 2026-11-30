import { describe, expect, it, vi } from 'vitest';
import { createTurnAsker } from './asks';
import { NOBODY_ASKED, NOT_ASKED } from './policy';
import type { ToolAsk, ToolAskAnswer } from './types';

describe('keyed asks (createTurnAsker)', () => {
  it('raises the ask, normalizes detail and generates an id when omitted', async () => {
    const seen: ToolAsk[] = [];
    const asker = createTurnAsker(async (ask) => {
      seen.push(ask);
      return { allow: true, reason: 'person allowed it' };
    });

    const controller = new AbortController();
    const answer = await asker.ask(
      { keyId: 'web.browse', tool: 'web_search', detail: `  https://example.com/a\n\t${'x'.repeat(400)}  ` },
      controller.signal,
    );

    expect(answer).toEqual({ allow: true, reason: 'person allowed it' });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.id).toMatch(/^[0-9a-f]{32}$/);
    expect(seen[0]?.detail.length).toBe(300);
    expect(seen[0]?.detail).not.toMatch(/\n|\t/);
  });

  it('aborts promptly while waiting even if the transport ignores the signal', async () => {
    let releaseTransport!: (answer: ToolAskAnswer) => void;
    const asker = createTurnAsker(
      () =>
        new Promise<ToolAskAnswer>((resolve) => {
          releaseTransport = resolve;
        }),
    );

    const controller = new AbortController();
    const pending = asker.ask(
      { keyId: 'browser.use', tool: 'browser_navigate', detail: 'https://example.com' },
      controller.signal,
    );

    controller.abort();
    const answer = await pending;
    expect(answer).toEqual({ allow: false, reason: 'the turn stopped' });

    // Resolving the orphaned transport later must not mutate remembered answers or crash.
    releaseTransport({ allow: true, reason: 'late yes', remember: true });
    expect(asker.remembered('browser.use')).toBeUndefined();
  });

  it('returns immediately when signal is already aborted without raising the ask', async () => {
    const raise = vi.fn(async () => ({ allow: true, reason: 'yes' }));
    const asker = createTurnAsker(raise);
    const controller = new AbortController();
    controller.abort();

    const answer = await asker.ask(
      { keyId: 'web.browse', tool: 'web_search', detail: 'query' },
      controller.signal,
    );
    expect(answer).toEqual({ allow: false, reason: 'the turn stopped' });
    expect(raise).not.toHaveBeenCalled();
  });

  it('remembers answers for the rest of the turn when remember is true, scoped by key or tool', async () => {
    const raise = vi.fn(async (ask: ToolAsk): Promise<ToolAskAnswer> => {
      if (ask.keyId === 'web.browse') {
        return { allow: true, reason: 'allowed for this turn', remember: true };
      }
      return {
        allow: true,
        reason: 'allowed tool for this turn',
        remember: true,
        rememberScope: 'tool',
      };
    });

    const asker = createTurnAsker(raise);
    const signal = new AbortController().signal;

    // First web.browse call asks; second call with another web.browse tool uses remembered answer.
    expect(await asker.ask({ keyId: 'web.browse', tool: 'web_search', detail: 'q1' }, signal)).toMatchObject({
      allow: true,
    });
    expect(
      await asker.ask({ keyId: 'web.browse', tool: 'WebFetch', detail: 'https://example.com' }, signal),
    ).toMatchObject({ allow: true });
    expect(raise).toHaveBeenCalledTimes(1);

    // Tool-scoped remember on browser.use only skips re-asking for that exact tool.
    expect(
      await asker.ask(
        { keyId: 'browser.use', tool: 'browser_navigate', detail: 'https://example.com' },
        signal,
      ),
    ).toMatchObject({ allow: true });
    expect(
      await asker.ask(
        { keyId: 'browser.use', tool: 'browser_navigate', detail: 'https://example.com/2' },
        signal,
      ),
    ).toMatchObject({ allow: true });
    expect(raise).toHaveBeenCalledTimes(2);

    expect(
      await asker.ask({ keyId: 'browser.use', tool: 'browser_click', detail: 'button' }, signal),
    ).toMatchObject({ allow: true });
    expect(raise).toHaveBeenCalledTimes(3);

    // A separate turn gets a fresh asker with no remembered answers.
    const nextTurnAsker = createTurnAsker(raise);
    expect(nextTurnAsker.remembered('web.browse')).toBeUndefined();
  });

  it('fails closed when nobody can be asked or when the ask transport throws', async () => {
    const signal = new AbortController().signal;

    const noHandler = createTurnAsker();
    expect(await noHandler.ask({ keyId: 'web.browse', tool: 'web_search', detail: 'q' }, signal)).toEqual({
      allow: false,
      reason: 'nobody can be asked in this turn',
      message: NOBODY_ASKED,
    });

    const broken = createTurnAsker(async () => {
      throw new Error('socket closed');
    });
    expect(await broken.ask({ keyId: 'web.browse', tool: 'web_search', detail: 'q' }, signal)).toMatchObject({
      allow: false,
      message: NOT_ASKED,
    });
  });
});
